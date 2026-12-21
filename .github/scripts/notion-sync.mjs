// Keeps دفتري and Notion «مهام بثينة — القائمة الرئيسية» in step, in both directions.
//
// Notion → دفتري: writes notion-sync.json into the gist دفتري syncs with. It lists
// her Notion tasks (open, plus ones closed in the last 60 days) with their status,
// date and last edit. دفتري reads it on every sync and, for each task it holds
// that matches one (by Notion id, or by title), takes Notion's version when Notion
// was edited later: closes what was closed there, moves what was moved.
//
// دفتري → Notion: reads daftari-data.json from the same gist. For every task linked
// to a Notion page that was edited later in دفتري than in Notion, a different
// done-state or date is written back to Notion.
//
// It also refreshes notion-inbox.json — every open task of hers in Notion, whatever its
// date or age — which دفتري adds on its own, and ticks «أُرسلت لدفتري» on each page
// once دفتري holds it.
//
// The workflow runs this every few minutes (see notion-inbox.yml); the gist is written
// only when Notion's side changed, and the slower diagnostics run once per round.
//
// «الخانة»: a select in Notion holding each task's slot, kept in step both ways (see
// ensureSlotProp and the «الخانة, both ways» section).
const { NOTION_TOKEN, GIST_TOKEN } = process.env;
let GIST_ID = process.env.GIST_ID || '';
const DB_ID = '4192c1980e0a81879b6fca51092545b6';
const DS_ID = '4192c198-0e0a-81bf-8bd3-000b9ef953e6';
const DATA_FILE = 'daftari-data.json';
const INBOX_FILE = 'notion-inbox.json';
const SYNC_FILE = 'notion-sync.json';
const NOT_HERS = ['👤 حمزة'];
// Claude's section is brought over too, on the Claude slot, so دفتري lists it under «كلود ينفذ»
const CLAUDE_SECTION = '🤖 على كلوديا';
const DONE = 'خلصت', OPEN = 'لم تبدأ';

// ---- الخانة (the slot) ----
// One of these per task, the same list دفتري holds in state.actionTypes. Notion keeps
// it in a select called «الخانة»; the script creates that property if it is missing.
const SLOT_PROP = 'الخانة';
const SENT_PROP = 'أُرسلت لدفتري', SENT_DATE_PROP = 'تاريخ الإرسال';
const SLOT_SOCIAL = '📲 سوشيال ميديا', SLOT_VOICE = '🎙️ تسجيل بصوتي', SLOT_SHOOT = '📸 تصوير',
  SLOT_APPROVE = '✅ اعتماد وقرار', SLOT_SALES = '💰 بيع ومتابعة عميلات', SLOT_CLAUDE = '🤖 مجدول على كلود',
  SLOT_ADMIN = '🗂️ إدارة وأمور ثانية', SLOT_PERSONAL = '👤 شخصي';
const SOCIAL_SUBS = ['ستوري', 'ريل', 'كاروسيل', 'تيليجرام', 'منشور'];
const SLOTS = [SLOT_SOCIAL, ...SOCIAL_SUBS.map(s => `${SLOT_SOCIAL}: ${s}`),
  SLOT_VOICE, SLOT_SHOOT, SLOT_APPROVE, SLOT_SALES, SLOT_CLAUDE, SLOT_ADMIN, SLOT_PERSONAL];
const SLOT_SET = new Set(SLOTS);
const slotNorm = s => String(s || '').replace(/[ً-ٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
// the same title rule دفتري uses (autoSlot in index.html), in the same order
function inferSlot(title, personal) {
  const s = String(title || ''), n = slotNorm(s);
  const words = n.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');
  if (/^\s*🤖/.test(s) || /مجدول علي كلود/.test(n)) return SLOT_CLAUDE;
  if (/🎙/.test(s) || /سجلي|تسجيل|صوت|فويس/.test(n)) return SLOT_VOICE;
  if (/📸/.test(s) || /صوري|تصوير/.test(n)) return SLOT_SHOOT;
  if (/✅/.test(s) || /اعتمدي|قرري|اختاري|راجعي/.test(n)) return SLOT_APPROVE;
  if (/ستوري/.test(n)) return `${SLOT_SOCIAL}: ستوري`;
  if (words.some(w => /^(ال|لل|بال|وال|ك|ب|ل|و)?ريل(ز|ات|ين)?$/.test(w))) return `${SLOT_SOCIAL}: ريل`;
  if (/كاروسيل/.test(n)) return `${SLOT_SOCIAL}: كاروسيل`;
  if (/تيليجرام/.test(n)) return `${SLOT_SOCIAL}: تيليجرام`;
  if (words.some(w => /^(ال|وال)?(رد|ردود|ردا)$/.test(w)) || /عميل|مشترك|بيع/.test(n)) return SLOT_SALES;
  if (personal) return SLOT_PERSONAL;
  return SLOT_ADMIN;
}
const MAX_SLOT_WRITES = 150;   // per run, so a first run over a long list stays short
if (!NOTION_TOKEN || !GIST_TOKEN) { console.error('NOTION_TOKEN and GIST_TOKEN secrets are required'); process.exit(1); }
// any failure is printed as an Actions annotation, which shows on the run page
process.on('uncaughtException', e => { console.log('::error::' + String(e && e.stack || e).replace(/\n/g, ' | ').slice(0, 900)); process.exit(1); });
process.on('unhandledRejection', e => { console.log('::error::' + String(e && e.stack || e).replace(/\n/g, ' | ').slice(0, 900)); process.exit(1); });

const riyadh = new Date(Date.now() + 3 * 3600e3);
const today = riyadh.toISOString().slice(0, 10);
const tomorrow = new Date(riyadh.getTime() + 24 * 3600e3).toISOString().slice(0, 10);
const week = new Date(riyadh.getTime() + 7 * 24 * 3600e3).toISOString().slice(0, 10);
const since = new Date(Date.now() - 60 * 24 * 3600e3).toISOString();

const nfetch = (url, init = {}, version = '2022-06-28') => fetch(url, { ...init, headers: {
  Authorization: `Bearer ${NOTION_TOKEN}`, 'Notion-Version': version, 'Content-Type': 'application/json' } });

async function queryDb(dbId, dsId, filter) {
  const run = async (url, version) => {
    const out = []; let cursor;
    do {
      const res = await nfetch(url, { method: 'POST', body: JSON.stringify({ filter, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) }, version);
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      const j = await res.json(); out.push(...j.results); cursor = j.has_more ? j.next_cursor : null;
    } while (cursor);
    return out;
  };
  try { return await run(`https://api.notion.com/v1/databases/${dbId}/query`, '2022-06-28'); }
  catch (e) { console.log('database query failed, trying data source:', e.message);
    return await run(`https://api.notion.com/v1/data_sources/${dsId}/query`, '2025-09-03'); }
}
const query = filter => queryDb(DB_ID, DS_ID, filter);

const txt = p => (p && (p.title || p.rich_text) || []).map(r => r.plain_text).join('').trim();
function readPage(pg) {
  const P = pg.properties || {};
  const section = P['القسم'] && P['القسم'].select && P['القسم'].select.name;
  if (NOT_HERS.includes(section)) return null;
  const title = txt(P['المهمة']); if (!title) return null;
  const status = P['الحالة'] && P['الحالة'].status && P['الحالة'].status.name || '';
  const steps = txt(P['الخطوات']), doneWhen = txt(P['تخلص لما']);
  const project = P['المشروع'] && P['المشروع'].select && P['المشروع'].select.name;
  return {
    id: pg.id.replace(/-/g, ''),
    title,
    done: status === DONE,
    status,
    due: P['الموعد'] && P['الموعد'].date && P['الموعد'].date.start ? P['الموعد'].date.start.slice(0, 10) : '',
    cat: project === 'شخصي' ? 'شخصية' : 'عمل',
    pri: P['أهم 3'] && P['أهم 3'].checkbox ? 'عالية' : 'متوسطة',
    link: (P['الرابط'] && P['الرابط'].url) || '',
    desc: [steps, doneWhen ? `تخلص لما: ${doneWhen}` : ''].filter(Boolean).join('\n'),
    slot: (P[SLOT_PROP] && P[SLOT_PROP].select && P[SLOT_PROP].select.name) || '',
    claude: section === CLAUDE_SECTION,
    sent: !!(P[SENT_PROP] && P[SENT_PROP].checkbox),
    created: Date.parse(pg.created_time) || 0,
    edited: Date.parse(pg.last_edited_time) || 0,
  };
}

// the «الخانة» select must exist before anything is written to it: it is created here
// when missing (all the values, so the board is ready), and a failure only turns the
// slot sync off for this run — the rest of the sync does not depend on it
let SCHEMA = {};
async function ensureSlotProp() {
  let base = null, props = null;
  for (const [url, v] of [[`https://api.notion.com/v1/databases/${DB_ID}`, '2022-06-28'],
                          [`https://api.notion.com/v1/data_sources/${DS_ID}`, '2025-09-03']]) {
    try { const r = await nfetch(url, {}, v); if (r.ok) { props = (await r.json()).properties || {}; base = { url, v }; break; } } catch (e) { /* try the next */ }
  }
  if (!props) { console.log('::warning::slot sync off: could not read the Notion schema'); return false; }
  SCHEMA = props;
  const p = props[SLOT_PROP];
  if (p && p.type === 'select') return true;
  if (p) { console.log(`::warning::slot sync off: «${SLOT_PROP}» exists in Notion but is a ${p.type}, not a select`); return false; }
  const body = JSON.stringify({ properties: { [SLOT_PROP]: { select: { options: SLOTS.map(name => ({ name })) } } } });
  for (const [url, v] of [[base.url, base.v], [`https://api.notion.com/v1/data_sources/${DS_ID}`, '2025-09-03'],
                          [`https://api.notion.com/v1/databases/${DB_ID}`, '2022-06-28']]) {
    const r = await nfetch(url, { method: 'PATCH', body }, v);
    if (r.ok) { console.log(`::notice::created the Notion property «${SLOT_PROP}»`); return true; }
    console.log(`::warning::creating «${SLOT_PROP}» failed on ${url.split('/').slice(-2, -1)[0]}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
  return false;
}

const HAS_SLOT = await ensureSlotProp();
const pages = await query({ or: [
  { property: 'الحالة', status: { does_not_equal: DONE } },
  { timestamp: 'last_edited_time', last_edited_time: { on_or_after: since } },
] });
const notion = pages.map(readPage).filter(Boolean);
const byId = new Map(notion.map(n => [n.id, n]));

// ---- stories: the social table «📅 جدول السوشيال ميديا» ----
// Each story she publishes herself (ready, waiting on her, or not confirmed) becomes
// its own task in دفتري on the story slot, with its time, sticker and picture, and
// stands in the day's «📲 ستوري» part. Ticked off in دفتري → «✔️ انتشر» in the table.
// Changed in the table (date, picture, sticker, posted) → changed in دفتري. The same
// list goes to widget/stories.json in this repo for the iPhone widget.
// The Notion integration must be connected to the page «Social Media Operations»;
// until it is, this part is skipped with a warning and the rest runs as before.
const SOCIAL_DB = '43c2c1980e0a81b1ba40fc4272ed49fe', SOCIAL_DS = '43c2c198-0e0a-81b4-ad40-000b276b3795';
const STORY_SLOT = `${SLOT_SOCIAL}: ستوري`;
const POSTED = '✔️ انتشر', ON_CLAUDE = '🤖 مجدول على كلود';
const HERS = new Set(['✅ جاهز للنشر', '📸 ينتظر تصويرك أو صوتك', '❔ ما تأكدت']);
const sel = p => (p && p.select && p.select.name) || '';
const dayShift = d => new Date(riyadh.getTime() + d * 24 * 3600e3).toISOString().slice(0, 10);
function storyPeriod(time) {
  const m = /(\d{1,2})(?::(\d{2}))?\s*([صم])/.exec(time || ''); if (!m) return '';
  let h = (+m[1]) % 12; if (m[3] === 'م') h += 12;
  return h < 12 ? 'صباح' : h < 16 ? 'ظهر' : 'مساء';
}
function readStory(pg) {
  const P = pg.properties || {};
  const name = txt(P['المنشور']); if (!name) return null;
  const status = sel(P['الحالة']);
  const posted = status === POSTED || !!(P['نُشر'] && P['نُشر'].checkbox);
  const time = txt(P['الوقت']), sticker = sel(P['الملصق']), text = txt(P['نص الملصق']),
    options = txt(P['الخيارات']), word = txt(P['كلمة الخاص']), ask = txt(P['المطلوب منك']), note = txt(P['ملاحظة']);
  const link = (P['التسليم'] && P['التسليم'].url) || '';
  const due = P['التاريخ'] && P['التاريخ'].date && P['التاريخ'].date.start ? P['التاريخ'].date.start.slice(0, 10) : '';
  const hasSticker = sticker && sticker !== 'بدون ملصق';
  const desc = [
    time && `⏰ الوقت: ${time}`,
    link && `🖼️ الصورة: ${link}`,
    `🏷️ الملصق: ${hasSticker ? sticker + (text ? ` — «${text}»` : '') : 'بدون ملصق'}`,
    options && `الخيارات: ${options}`,
    word && `💬 كلمة الخاص: ${word}`,
    ask && `المطلوب منك: ${ask}`,
    note && `ملاحظة: ${note}`,
    'تخلص لما: تنشرينه وتعلّمينه ✓ هنا، وينكتب «انتشر» في جدول السوشيال.',
  ].filter(Boolean).join('\n');
  return { id: pg.id.replace(/-/g, ''), title: `📲 ستوري${time ? ' ' + time : ''}: «${name}»`, name, status, posted,
    done: posted || status === ON_CLAUDE, hers: HERS.has(status), due, link, desc, slot: STORY_SLOT,
    cat: 'عمل', pri: 'متوسطة', per: storyPeriod(time), ask,
    story: { time, sticker: hasSticker ? sticker : '', text, options, word },
    edited: Date.parse(pg.last_edited_time) || 0 };
}
let stories = [], STORIES_OK = false;
try {
  const sp = await queryDb(SOCIAL_DB, SOCIAL_DS, { and: [
    { property: 'النوع', select: { equals: '📲 ستوري' } },
    { property: 'التاريخ', date: { on_or_after: dayShift(-7) } } ] });
  stories = sp.map(readStory).filter(Boolean); STORIES_OK = true;
} catch (e) {
  console.log('::warning::جدول السوشيال ما انقرأ (اربطي تكامل نوشن بصفحة Social Media Operations): ' + String(e.message).slice(0, 200));
}
const storyById = new Map(stories.map(s => [s.id, s]));

// ---- gist ----
const gh = (path, init = {}) => fetch('https://api.github.com' + path, { ...init, headers: {
  Authorization: `Bearer ${GIST_TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', ...(init.headers || {}) } });
if (!GIST_ID) {
  for (let page = 1; page <= 5 && !GIST_ID; page++) {
    const r = await gh(`/gists?per_page=100&page=${page}`); if (!r.ok) throw new Error('gist list ' + r.status);
    const list = await r.json(); if (!list.length) break;
    const g = list.find(g => g.files && g.files[DATA_FILE]); if (g) GIST_ID = g.id;
  }
  if (!GIST_ID) throw new Error('could not find the gist with ' + DATA_FILE);
}
const gr = await gh(`/gists/${GIST_ID}`); if (!gr.ok) throw new Error('gist read ' + gr.status);
const gist = await gr.json();
let daftari = { tasks: [] };
const df = gist.files && gist.files[DATA_FILE];
if (df) {
  let body = df.content;
  if (df.truncated && df.raw_url) { const raw = await fetch(df.raw_url, { headers: { Authorization: `Bearer ${GIST_TOKEN}` } });
    if (!raw.ok) throw new Error('could not read the full ' + DATA_FILE + ': ' + raw.status); body = await raw.text(); }
  daftari = JSON.parse(body || '{}');
}

// ---- the script's own slot writes ----
// Writing «الخانة» into a page makes Notion stamp it as edited, and دفتري takes
// Notion's version of any page edited since it last looked (dates, link, steps).
// So an edit made only by this script must not look like one: each write is
// remembered (the time Notion gave it, and the edit time before it), and while the
// page's last edit is still exactly that one, it is reported with the earlier time.
const SLOT_REC_FILE = 'notion-slot-writes.json';
let slotRec = {};
try { const f = gist.files && gist.files[SLOT_REC_FILE]; if (f && f.content) slotRec = JSON.parse(f.content) || {}; } catch { slotRec = {}; }
for (const n of notion) { const r = slotRec[n.id]; if (r && n.edited === r.own) n.edited = r.before; }

// ---- دفتري → Notion ----
// the same title test دفتري uses, so both sides pair the same tasks
const norm = s => String(s || '').replace(/[ً-ٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي')
  .replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const byTitle = new Map();
for (const n of notion) { const k = norm(n.title); byTitle.set(k, byTitle.has(k) ? null : n); }
// only tasks دفتري has paired with a page (it does so for open tasks with the
// same title): a title alone is not enough to close or move a Notion task
const linkOf = t => t.notionId || (String(t.id || '').startsWith('notion-') ? t.id.slice(7) : '');

let wrote = 0;
for (const t of (daftari.tasks || [])) {
  if (!t || t.recurType) continue;
  const n = byId.get(linkOf(t)); if (!n) continue;
  // a task she ticked off in دفتري closes in Notion whatever was edited there
  // since: a date moved in Notion must not keep a finished task open
  if (t.done && !n.done) {
    const r = await nfetch(`https://api.notion.com/v1/pages/${n.id}`, { method: 'PATCH', body: JSON.stringify({ properties: { 'الحالة': { status: { name: DONE } } } }) });
    if (r.ok) { n.done = true; n.status = DONE; n.edited = Date.now(); wrote++; }
    continue;
  }
  if (!((t.updatedAt || 0) > n.edited)) continue;
  // دفتري must have seen Notion's latest change first, or a stale value here would undo it
  if ((t.notionSeen || 0) < n.edited) continue;
  // a task closed in Notion is never reopened from here: only closing and moving
  // travel this way, which is all she does to a task in دفتري
  if (n.done) continue;
  const props = {};
  const tDone = !!t.done;
  if (tDone) props['الحالة'] = { status: { name: DONE } };
  const tDue = t.due || '';
  if (!tDone && tDue && tDue !== n.due) props['الموعد'] = { date: { start: tDue } };
  if (!Object.keys(props).length) continue;
  const res = await nfetch(`https://api.notion.com/v1/pages/${n.id}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) });
  if (!res.ok) { console.log('notion update failed', n.id, res.status, await res.text()); continue; }
  const j = await res.json();
  if (props["الحالة"]) { n.done = true; n.status = DONE; }
  if (props['الموعد']) n.due = tDue;
  n.edited = Date.parse(j.last_edited_time) || Date.now();
  wrote++;
}

// ---- دفتري → the social table (stories) ----
let storyWrites = 0;
for (const t of (daftari.tasks || [])) {
  if (!t || t.recurType) continue;
  const s = storyById.get(linkOf(t)); if (!s) continue;
  const props = {};
  if (t.done && !s.done) { props['الحالة'] = { select: { name: POSTED } }; props['نُشر'] = { checkbox: true }; }
  else if (!t.done && !s.done && (t.updatedAt || 0) > s.edited && (t.notionSeen || 0) >= s.edited && t.due && t.due !== s.due)
    props['التاريخ'] = { date: { start: t.due } };
  if (!Object.keys(props).length) continue;
  const r = await nfetch(`https://api.notion.com/v1/pages/${s.id}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) });
  if (!r.ok) { console.log('::warning::story write failed', s.id, r.status, (await r.text()).slice(0, 200)); continue; }
  const j = await r.json();
  if (props['الحالة']) { s.done = s.posted = true; s.status = POSTED; }
  if (props['التاريخ']) s.due = t.due;
  s.edited = Date.parse(j.last_edited_time) || Date.now(); storyWrites++;
}

// ---- open tasks that only دفتري has → Notion ----
// Notion is the one list. A task added straight to دفتري (by hand, by an import
// link, from the first-week batch) is copied into Notion once, so it can be seen,
// tidied and closed from there like the rest. Next run it pairs by title.
const known = new Set(notion.map(n => norm(n.title)));
const unhtml = s => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const rt = s => [{ type: 'text', text: { content: String(s).slice(0, 1900) } }];
let created = 0, createErr = '';
for (const t of (daftari.tasks || [])) {
  if (created >= 200) break;
  if (!t || t.recurType || t.done || !t.title) continue;
  if (t.notionId || String(t.id || '').startsWith('notion-')) continue;
  const k = norm(t.title); if (!k || known.has(k)) continue;
  if (stories.some(s => norm(s.title) === k)) continue;
  const props = {
    'المهمة': { title: rt(t.title) },
    'الحالة': { status: { name: OPEN } },
    'المشروع': { select: { name: t.category === 'personal' ? 'شخصي' : 'سما النخبة' } },
    'المفتاح': { rich_text: rt('من-دفتري') },
    'القسم': { select: { name: '📥 من دفتري — للمراجعة' } },
  };
  const due = t.due || '';
  if (due) props['الموعد'] = { date: { start: due } };
  const steps = unhtml(t.longNote || t.note || '').trim();
  if (steps) props['الخطوات'] = { rich_text: rt(steps) };
  if (t.link) props['الرابط'] = { url: t.link };
  if (HAS_SLOT) props[SLOT_PROP] = { select: { name: SLOT_SET.has(t.actionType) ? t.actionType : inferSlot(t.title, t.category === 'personal') } };
  const res = await nfetch('https://api.notion.com/v1/pages', { method: 'POST',
    body: JSON.stringify({ parent: { database_id: DB_ID }, properties: props }) });
  if (!res.ok) { const why = await res.text(); if (!createErr) createErr = res.status + ' ' + why.slice(0, 400); continue; }
  const j = await res.json();
  known.add(k); created++;
  notion.push({ id: j.id.replace(/-/g, ''), title: t.title, done: false, status: OPEN, due,
    cat: props['المشروع'].select.name === 'شخصي' ? 'شخصية' : 'عمل', pri: 'متوسطة', link: t.link || '', desc: steps,
    slot: props[SLOT_PROP] ? props[SLOT_PROP].select.name : '', created: Date.now(),
    edited: Date.parse(j.last_edited_time) || Date.now() });
}

// ---- الخانة, both ways ----
// Notion → دفتري travels in notion-sync.json / notion-inbox.json (below). Here is the
// other direction, and the first fill: a page with no slot gets دفتري's (or, for a page
// only Notion has, the one the title rule gives); a page whose slot differs from the
// task's takes the task's only when the task was changed after the page and دفتري had
// seen the page's latest edit — otherwise Notion's choice stands and دفتري adopts it.
let slotWrites = 0, slotErr = '';
const localOf = new Map();
for (const t of (daftari.tasks || [])) { if (!t || t.recurType) continue; const k = linkOf(t); if (k) localOf.set(k, t); }
if (HAS_SLOT) {
  for (const n of notion) {
    if (slotWrites >= MAX_SLOT_WRITES) break;
    if (n.done) continue;
    const t = localOf.get(n.id);
    const mine = t && SLOT_SET.has(t.actionType) ? t.actionType : '';
    let want = '';
    if (!n.slot) want = n.claude ? SLOT_CLAUDE : (mine || inferSlot(n.title, n.cat === 'شخصية'));
    else if (mine && mine !== n.slot && (t.updatedAt || 0) > n.edited && (t.notionSeen || 0) >= n.edited) want = mine;
    if (!want || want === n.slot) continue;
    const r = await nfetch(`https://api.notion.com/v1/pages/${n.id}`, { method: 'PATCH',
      body: JSON.stringify({ properties: { [SLOT_PROP]: { select: { name: want } } } }) });
    if (!r.ok) { if (!slotErr) slotErr = r.status + ' ' + (await r.text()).slice(0, 300); continue; }
    const j = await r.json();
    slotRec[n.id] = { own: Date.parse(j.last_edited_time) || Date.now(), before: n.edited };
    n.slot = want; slotWrites++;
  }
  if (slotErr) console.log('::warning::Notion slot write: ' + slotErr);
}
// ---- «أُرسلت لدفتري» ----
// A page is marked sent (with the day) once دفتري holds a task linked to it, so
// Notion shows at a glance what has reached دفتري. Like the slot, this write is the
// script's own: it is remembered so دفتري does not take it for a change in Notion.
let sentWrites = 0, sentErr = '';
const HAS_SENT = !!(SCHEMA[SENT_PROP] && SCHEMA[SENT_PROP].type === 'checkbox');
const HAS_SENT_DATE = !!(SCHEMA[SENT_DATE_PROP] && SCHEMA[SENT_DATE_PROP].type === 'date');
if (HAS_SENT) {
  for (const n of notion) {
    if (sentWrites >= MAX_SLOT_WRITES) break;
    if (n.done || n.sent || !localOf.has(n.id)) continue;
    const props = { [SENT_PROP]: { checkbox: true } };
    if (HAS_SENT_DATE) props[SENT_DATE_PROP] = { date: { start: today } };
    const r = await nfetch(`https://api.notion.com/v1/pages/${n.id}`, { method: 'PATCH', body: JSON.stringify({ properties: props }) });
    if (!r.ok) { if (!sentErr) sentErr = r.status + ' ' + (await r.text()).slice(0, 300); continue; }
    const j = await r.json();
    slotRec[n.id] = { own: Date.parse(j.last_edited_time) || Date.now(), before: n.edited };
    n.sent = true; sentWrites++;
  }
  if (sentErr) console.log('::warning::Notion sent mark: ' + sentErr);
}
for (const id of Object.keys(slotRec)) if (!notion.some(n => n.id === id)) delete slotRec[id];

// ---- Notion → دفتري ----
// every open task of hers in Notion, whatever its date (or none) and however old, so
// every task Claude adds there reaches دفتري on its own, with no button to press.
// Postponed or cancelled ones are left out; دفتري skips what it already has (by Notion
// id or title) and what she deleted there.
const POSTPONED = /مؤجل|ملغ|ألغي|الغي|أرشيف|ارشيف|متوقف/;
for (const n of notion) if (n.claude) n.slot = SLOT_CLAUDE;   // Claude's section is the Claude slot, whatever was written
const inbox = notion.filter(n => !n.done && !POSTPONED.test(n.status || ''))
  .map(({ id, title, cat, pri, due, link, desc, slot }) => ({ id, title, cat, pri, per: '', due, link, desc, slot }))
  .concat(stories.filter(s => s.hers && !s.done && s.due >= today)
    .map(({ id, title, cat, pri, per, due, link, desc, slot, story }) => ({ id, title, cat, pri, per, due, link, desc, slot, story })))
  .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
const sync = notion.map(({ id, title, done, due, link, desc, slot, edited }) => ({ id, title, done, due, link, desc, slot, edited }))
  .concat(stories.map(({ id, title, done, due, link, desc, slot, edited, story }) => ({ id, title, done, due, link, desc, slot, edited, story })));
const files = {
  [SLOT_REC_FILE]: { content: JSON.stringify(slotRec) },
  [INBOX_FILE]: { content: JSON.stringify({ generatedAt: new Date().toISOString(), items: inbox }, null, 1) },
  [SYNC_FILE]: { content: JSON.stringify({ generatedAt: new Date().toISOString(), today, items: sync }) },
};
const open = (daftari.tasks || []).filter(t => t && !t.done && !t.recurType).length;
if (createErr) console.log('::warning::Notion create: ' + createErr);
// the slower checks below run once per round of the workflow, not every few minutes
const DIAG = process.env.DIAG !== '0';
// tasks she ticked off that came back open, from the gist's own history
if (DIAG) try {
  const cr = await gh(`/gists/${GIST_ID}/commits?per_page=60`);
  const commits = cr.ok ? await cr.json() : [];
  const weekAgo = Date.now() - 8 * 24 * 3600e3;
  const wasDone = new Map();
  for (const c of commits) {
    if (Date.parse(c.committed_at) < weekAgo) break;
    const vr = await gh(`/gists/${GIST_ID}/${c.version}`); if (!vr.ok) continue;
    const v = await vr.json(); const f = v.files && v.files[DATA_FILE]; if (!f) continue;
    let body = f.content;
    if (f.truncated && f.raw_url) { const r = await fetch(f.raw_url, { headers: { Authorization: `Bearer ${GIST_TOKEN}` } }); if (!r.ok) continue; body = await r.text(); }
    let d; try { d = JSON.parse(body); } catch { continue; }
    for (const t of (d.tasks || [])) if (t && t.done && !wasDone.has(t.id)) wasDone.set(t.id, t.doneAt || c.committed_at.slice(0, 10));
  }
  const back = (daftari.tasks || []).filter(t => t && !t.done && !t.recurType && wasDone.has(t.id));
  console.log('::notice::REOPENED ' + back.length + '%0A' + back.map(t => `${t.id} | ${wasDone.get(t.id)} | ${linkOf(t) || '-'} | ${String(t.title).slice(0, 60)}`).join('%0A'));
  const seen = new Map(); const dups = [];
  for (const n of notion) { if (n.done) continue; const k = norm(n.title); if (seen.has(k)) dups.push(`${n.title.slice(0, 50)} | ${n.due || '-'} / ${seen.get(k).due || '-'}`); else seen.set(k, n); }
  console.log('::notice::DUPS ' + dups.length + '%0A' + dups.join('%0A'));
} catch (e) { console.log('::notice::history check failed ' + e.message); }
if (DIAG) { const probe = (daftari.tasks || []).filter(t => t && !t.done && !t.recurType && /كاروسيل|ريل|ستوري|فويس/.test(t.title || ''));
  console.log('::notice::PROBE ' + probe.length + '%0A' + probe.map(t => `${t.id} | ${linkOf(t) ? 'N' : 'local'} | ${t.due || '-'} | link:${t.link ? 'Y' : '-'} | note:${(t.longNote || '').length} | ${String(t.title).slice(0, 55)}`).join('%0A')); }
// what دفتري shows for today, to see why it is longer than Notion's
if (DIAG) { const td = today;
  const act = (daftari.tasks || []).filter(t => t && !t.done && !t.recurType && (!t.due || t.due <= td));
  const lines = act.map(t => { const n = byId.get(linkOf(t));
    return `${t.due || '-'} | ${n ? (n.done ? 'N:done' : 'N:' + (n.due || '-')) : (linkOf(t) ? 'N:?' : 'local')} | ${(t.createdAt || '')} | ${String(t.title).slice(0, 50)}`; });
  console.log('::notice::TODAY ' + act.length + '%0A' + lines.join('%0A'));
}
console.log(`::notice::دفتري: ${(daftari.tasks || []).length} مهمة (${open} مفتوحة) · Notion: ${notion.length} · رجعت لـNotion: ${wrote} · انضافت لـNotion: ${created} · خانات انكتبت: ${slotWrites} · علّمت أُرسلت: ${sentWrites}${HAS_SLOT ? '' : ' (الخانة معطّلة)'}`);
// ---- widget/stories.json: her stories for the coming week, for the iPhone widget ----
if (STORIES_OK && process.env.REPO_TOKEN && process.env.GITHUB_REPOSITORY) try {
  const items = stories.filter(s => (s.hers || s.posted) && s.due >= today && s.due <= dayShift(6))
    .map(s => ({ id: s.id, name: s.name, date: s.due, time: s.story.time, sticker: s.story.sticker, text: s.story.text,
      options: s.story.options, word: s.story.word, ask: s.ask, link: s.link, posted: s.posted,
      notion: `https://www.notion.so/${s.id}` }))
    .sort((a, b) => a.date.localeCompare(b.date) || storyPeriodSort(a.time) - storyPeriodSort(b.time));
  const path = 'widget/stories.json', api = `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/contents/${path}`;
  const hdr = { Authorization: `Bearer ${process.env.REPO_TOKEN}`, Accept: 'application/vnd.github+json' };
  const cur = await fetch(api + '?ref=main', { headers: hdr });
  let sha = null, old = null;
  if (cur.ok) { const j = await cur.json(); sha = j.sha; try { old = JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')); } catch { old = null; } }
  if (!old || JSON.stringify(old.items) !== JSON.stringify(items)) {
    const body = JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 1);
    const w = await fetch(api, { method: 'PUT', headers: { ...hdr, 'Content-Type': 'application/json' }, body: JSON.stringify({
      message: 'ستوريات الويدجت من جدول السوشيال', content: Buffer.from(body, 'utf8').toString('base64'), branch: 'main', ...(sha ? { sha } : {}) }) });
    console.log(w.ok ? `::notice::widget/stories.json: ${items.length} ستوري` : '::warning::widget write ' + w.status + ' ' + (await w.text()).slice(0, 200));
  }
} catch (e) { console.log('::warning::widget file: ' + e.message); }
// ---- widget/reels.json: reels for the coming week, for the iPhone widget «ريل اليوم» ----
if (process.env.REPO_TOKEN && process.env.GITHUB_REPOSITORY) try {
  const rp = await queryDb(SOCIAL_DB, SOCIAL_DS, { and: [
    { property: 'النوع', select: { equals: '🎬 ريل' } },
    { property: 'التاريخ', date: { on_or_after: today } } ] });
  const items = rp.map(pg => {
    const P = pg.properties || {}, name = txt(P['المنشور']); if (!name) return null;
    const status = sel(P['الحالة']), date = P['التاريخ'] && P['التاريخ'].date && P['التاريخ'].date.start ? P['التاريخ'].date.start.slice(0, 10) : '';
    const posted = status === POSTED || !!(P['نُشر'] && P['نُشر'].checkbox);
    if (!date || date > dayShift(6) || (!posted && status !== ON_CLAUDE && !HERS.has(status))) return null;
    return { id: pg.id.replace(/-/g, ''), name, date, time: txt(P['الوقت']),
      who: posted ? 'posted' : status === ON_CLAUDE ? 'claude' : 'her',
      ask: txt(P['المطلوب منك']), caption: txt(P['الكابشن']), word: txt(P['كلمة الخاص']),
      link: (P['التسليم'] && P['التسليم'].url) || '', notion: `https://www.notion.so/${pg.id.replace(/-/g, '')}` };
  }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || storyPeriodSort(a.time) - storyPeriodSort(b.time));
  const path = 'widget/reels.json', api = `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/contents/${path}`;
  const hdr = { Authorization: `Bearer ${process.env.REPO_TOKEN}`, Accept: 'application/vnd.github+json' };
  const cur = await fetch(api + '?ref=main', { headers: hdr });
  let sha = null, old = null;
  if (cur.ok) { const j = await cur.json(); sha = j.sha; try { old = JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')); } catch { old = null; } }
  if (!old || JSON.stringify(old.items) !== JSON.stringify(items)) {
    const body = JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 1);
    const w = await fetch(api, { method: 'PUT', headers: { ...hdr, 'Content-Type': 'application/json' }, body: JSON.stringify({
      message: 'ريلز الويدجت من جدول السوشيال', content: Buffer.from(body, 'utf8').toString('base64'), branch: 'main', ...(sha ? { sha } : {}) }) });
    console.log(w.ok ? `::notice::widget/reels.json: ${items.length} ريل` : '::warning::reels write ' + w.status + ' ' + (await w.text()).slice(0, 200));
  }
} catch (e) { console.log('::warning::reels file: ' + e.message); }
function storyPeriodSort(time) {
  const m = /(\d{1,2})(?::(\d{2}))?\s*([صم])/.exec(time || ''); if (!m) return 9999;
  let h = (+m[1]) % 12; if (m[3] === 'م') h += 12; return h * 60 + (+m[2] || 0);
}
console.log(`::notice::ستوري: ${stories.length} بالجدول · ${stories.filter(s => s.hers && !s.done && s.due >= today).length} عليك · انكتب «انتشر»/تاريخ: ${storyWrites}`);
// write only when Notion's side changed: each write is a new gist revision, and this
// now runs every few minutes (generatedAt alone is not a change)
const bodyOf = c => { try { const o = JSON.parse(c); if (o && typeof o === 'object') delete o.generatedAt; return JSON.stringify(o); } catch { return null; } };
const same = name => { const f = gist.files && gist.files[name]; return !!(f && !f.truncated && f.content) && bodyOf(f.content) === bodyOf(files[name].content); };
if (Object.keys(files).every(same)) { console.log('nothing changed in Notion since the last run'); process.exit(0); }
const w = await gh(`/gists/${GIST_ID}`, { method: 'PATCH', body: JSON.stringify({ files }) });
if (!w.ok) throw new Error('gist write ' + w.status + ' ' + await w.text());
console.log(`notion: ${notion.length} task(s) listed · ${inbox.length} in the inbox · ${wrote} written back from دفتري · ${created} copied from دفتري`);
