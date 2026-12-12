// last forced run 2026-12-12T07:34:39Z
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
// It also refreshes notion-inbox.json (open tasks due by tomorrow) as before, so
// new Notion tasks still arrive in دفتري for her approval.
const { NOTION_TOKEN, GIST_TOKEN } = process.env;
let GIST_ID = process.env.GIST_ID || '';
const DB_ID = '4192c1980e0a81879b6fca51092545b6';
const DS_ID = '4192c198-0e0a-81bf-8bd3-000b9ef953e6';
const DATA_FILE = 'daftari-data.json';
const INBOX_FILE = 'notion-inbox.json';
const SYNC_FILE = 'notion-sync.json';
const NOT_HERS = ['🤖 على كلوديا', '👤 حمزة'];
const DONE = 'خلصت', OPEN = 'لم تبدأ';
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

async function query(filter) {
  const run = async (url, version) => {
    const out = []; let cursor;
    do {
      const res = await nfetch(url, { method: 'POST', body: JSON.stringify({ filter, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) }, version);
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      const j = await res.json(); out.push(...j.results); cursor = j.has_more ? j.next_cursor : null;
    } while (cursor);
    return out;
  };
  try { return await run(`https://api.notion.com/v1/databases/${DB_ID}/query`, '2022-06-28'); }
  catch (e) { console.log('database query failed, trying data source:', e.message);
    return await run(`https://api.notion.com/v1/data_sources/${DS_ID}/query`, '2025-09-03'); }
}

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
    edited: Date.parse(pg.last_edited_time) || 0,
  };
}

const pages = await query({ or: [
  { property: 'الحالة', status: { does_not_equal: DONE } },
  { timestamp: 'last_edited_time', last_edited_time: { on_or_after: since } },
] });
const notion = pages.map(readPage).filter(Boolean);
const byId = new Map(notion.map(n => [n.id, n]));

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
  const res = await nfetch('https://api.notion.com/v1/pages', { method: 'POST',
    body: JSON.stringify({ parent: { database_id: DB_ID }, properties: props }) });
  if (!res.ok) { const why = await res.text(); if (!createErr) createErr = res.status + ' ' + why.slice(0, 400); continue; }
  const j = await res.json();
  known.add(k); created++;
  notion.push({ id: j.id.replace(/-/g, ''), title: t.title, done: false, status: OPEN, due,
    cat: props['المشروع'].select.name === 'شخصي' ? 'شخصية' : 'عمل', pri: 'متوسطة', link: t.link || '', desc: steps,
    edited: Date.parse(j.last_edited_time) || Date.now() });
}

// ---- Notion → دفتري ----
// the coming week, so tasks agreed in a chat show up in دفتري on their own
const inbox = notion.filter(n => !n.done && n.due && n.due <= week)
  .map(({ id, title, cat, pri, due, link, desc }) => ({ id, title, cat, pri, per: '', due, link, desc }))
  .sort((a, b) => a.due.localeCompare(b.due));
const sync = notion.map(({ id, title, done, due, link, desc, edited }) => ({ id, title, done, due, link, desc, edited }));
const files = {
  [INBOX_FILE]: { content: JSON.stringify({ generatedAt: new Date().toISOString(), items: inbox }, null, 1) },
  [SYNC_FILE]: { content: JSON.stringify({ generatedAt: new Date().toISOString(), today, items: sync }) },
};
const open = (daftari.tasks || []).filter(t => t && !t.done && !t.recurType).length;
if (createErr) console.log('::warning::Notion create: ' + createErr);
// tasks she ticked off that came back open, from the gist's own history
try {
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
{ const probe = (daftari.tasks || []).filter(t => t && !t.done && !t.recurType && /كاروسيل|ريل|ستوري|فويس/.test(t.title || ''));
  console.log('::notice::PROBE ' + probe.length + '%0A' + probe.map(t => `${t.id} | ${linkOf(t) ? 'N' : 'local'} | ${t.due || '-'} | link:${t.link ? 'Y' : '-'} | note:${(t.longNote || '').length} | ${String(t.title).slice(0, 55)}`).join('%0A')); }
// what دفتري shows for today, to see why it is longer than Notion's
{ const td = today;
  const act = (daftari.tasks || []).filter(t => t && !t.done && !t.recurType && (!t.due || t.due <= td));
  const lines = act.map(t => { const n = byId.get(linkOf(t));
    return `${t.due || '-'} | ${n ? (n.done ? 'N:done' : 'N:' + (n.due || '-')) : (linkOf(t) ? 'N:?' : 'local')} | ${(t.createdAt || '')} | ${String(t.title).slice(0, 50)}`; });
  console.log('::notice::TODAY ' + act.length + '%0A' + lines.join('%0A'));
}
console.log(`::notice::دفتري: ${(daftari.tasks || []).length} مهمة (${open} مفتوحة) · Notion: ${notion.length} · رجعت لـNotion: ${wrote} · انضافت لـNotion: ${created}`);
const w = await gh(`/gists/${GIST_ID}`, { method: 'PATCH', body: JSON.stringify({ files }) });
if (!w.ok) throw new Error('gist write ' + w.status + ' ' + await w.text());
console.log(`notion: ${notion.length} task(s) listed · ${inbox.length} in the inbox · ${wrote} written back from دفتري · ${created} copied from دفتري`);
