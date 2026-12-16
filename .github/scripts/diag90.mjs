const { GIST_TOKEN } = process.env; let GIST_ID = process.env.GIST_ID || '';
const h = { Authorization: `Bearer ${GIST_TOKEN}`, Accept: 'application/vnd.github+json' };
if (!GIST_ID) for (let p = 1; p <= 5 && !GIST_ID; p++) { const lr = await fetch('https://api.github.com/gists?per_page=100&page=' + p, { headers: h }); console.log('list', lr.status, 'tokenLen', (GIST_TOKEN||'').length, 'remaining', lr.headers.get('x-ratelimit-remaining'), 'used', lr.headers.get('x-ratelimit-used'), 'reset', new Date(1000*lr.headers.get('x-ratelimit-reset')).toISOString()); const l = await lr.json(); if (!l.length) break; const g = l.find(g => g.files && g.files['daftari-data.json']); if (g) GIST_ID = g.id; }
const r = await fetch('https://api.github.com/gists/' + GIST_ID, { headers: h });
console.log('gist', r.status, 'ratelimit-remaining', r.headers.get('x-ratelimit-remaining'), 'reset', r.headers.get('x-ratelimit-reset'));
const g = await r.json();
const files = {};
for (const [k, f] of Object.entries(g.files || {})) {
  let body = f.content || '';
  console.log('FILE', k, 'size', f.size, 'truncated', !!f.truncated, 'contentLen', body.length);
  if (f.truncated && f.raw_url) body = await (await fetch(f.raw_url, { headers: h })).text();
  try { files[k] = JSON.parse(body); } catch (e) { console.log('parse fail', k, e.message); }
}
const d = files['daftari-data.json'] || {}; const s = (files['notion-sync.json'] || {}).items || [];
const rec = files['notion-slot-writes.json'] || {};
const byId = new Map(s.map(n => [n.id, n]));
const iso = x => x ? new Date(x).toISOString() : '-';
for (const t of (d.tasks || [])) {
  if (!/٩٠|90/.test(t.title || '')) continue;
  const id = t.notionId || (String(t.id).startsWith('notion-') ? String(t.id).slice(7) : '');
  const n = byId.get(id) || byId.get(id.replace(/-/g, '')) ;
  console.log(['TASK', t.title.slice(0, 40), 'id=' + t.id, 'nid=' + id, 'due=' + t.due, 'done=' + !!t.done, 'seen=' + iso(t.notionSeen), 'upd=' + iso(t.updatedAt),
    'N.due=' + (n && n.due), 'N.edited=' + iso(n && n.edited), 'rec=' + JSON.stringify(rec[id] || null), 'lapsed=' + (t.lapsedFrom || '-')].join(' | '));
}
console.log('sync sample id format', s[0] && s[0].id);
