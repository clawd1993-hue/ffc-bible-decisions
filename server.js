// FFC Setter Bible — decisions + examples app. No deps. All data lives in a private GitHub repo (GH_REPO):
//   data/items.json (decisions), data/answers.json (B's rulings), data/examples.json (library), data/example-edits.json (B's corrections)
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path');
const PORT = process.env.PORT || 8790, ACCESS_KEY = process.env.ACCESS_KEY || 'dev', GH_TOKEN = process.env.GH_TOKEN || '';
const GH_REPO = process.env.GH_REPO || 'clawd1993-hue/ffc-bible-data', GH_BRANCH = process.env.GH_BRANCH || 'main';
const DATA = path.join(__dirname, 'data'), INDEX = path.join(__dirname, 'public', 'index.html');
const log = (...a) => console.log(new Date().toISOString(), ...a);
const FILES = { items: 'data/items.json', answers: 'data/answers.json', examples: 'data/examples.json', edits: 'data/example-edits.json', bible: 'data/FFC-SETTER-BIBLE.md' };
const EMPTY = { items: '{"items":[]}', answers: '{"updated":null,"answers":{}}', examples: '{"examples":[]}', edits: '{"updated":null,"edits":{}}', bible: '# FFC Setter Bible\n\nNot published yet.' };

function gh(method, p, body) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({ hostname: 'api.github.com', path: p, method, headers: { 'Authorization': `Bearer ${GH_TOKEN}`, 'User-Agent': 'ffc-bible', 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } },
      (res) => { let buf = ''; res.on('data', c => buf += c); res.on('end', () => { let j = null; try { j = JSON.parse(buf); } catch (e) { } resolve({ status: res.statusCode, json: j }); }); });
    req.on('error', (e) => resolve({ status: 0, json: { error: String(e) } })); if (data) req.write(data); req.end();
  });
}
const cache = {};
function localPath(k) { return path.join(DATA, path.basename(FILES[k])); }
async function load(k, force, ttl) {
  const c = cache[k];
  if (!force && c && Date.now() - c.at < (ttl || 4000)) return c;
  if (GH_TOKEN) {
    const r = await gh('GET', `/repos/${GH_REPO}/contents/${FILES[k]}?ref=${GH_BRANCH}`);
    if (r.status === 200 && r.json && r.json.content) { const txt = Buffer.from(r.json.content.replace(/\n/g, ''), 'base64').toString('utf8'); cache[k] = { at: Date.now(), sha: r.json.sha, txt }; try { fs.writeFileSync(localPath(k), txt); } catch (e) { } return cache[k]; }
    if (r.status === 404) { cache[k] = { at: Date.now(), sha: null, txt: EMPTY[k] }; return cache[k]; }
    log('GH load failed', k, r.status); if (c) return c;
  }
  try { return { sha: null, txt: fs.readFileSync(localPath(k), 'utf8'), stale: !!GH_TOKEN }; } catch (e) { return { sha: null, txt: EMPTY[k], stale: !!GH_TOKEN }; }
}
async function saveMap(k, mapKey, patch, who) {
  const ids = Object.keys(patch || {}); if (!ids.length) return { ok: true, n: 0 };
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await load(k, true); let data; try { data = JSON.parse(cur.txt); } catch (e) { data = JSON.parse(EMPTY[k]); }
    data[mapKey] = data[mapKey] || {}; const now = new Date().toISOString();
    for (const id of ids) data[mapKey][id] = { ...(data[mapKey][id] || {}), ...patch[id], ts: now, who: who || 'B' };
    data.updated = now; const body = JSON.stringify(data, null, 1); try { fs.writeFileSync(localPath(k), body); } catch (e) { }
    if (!GH_TOKEN) { cache[k] = { at: Date.now(), sha: null, txt: body }; return { ok: true, n: ids.length, local: true, updated: now }; }
    const msg = `${who || 'B'}: ${ids.length} ${mapKey} — ${ids.slice(0, 6).join(', ')}${ids.length > 6 ? '…' : ''}`;
    const r = await gh('PUT', `/repos/${GH_REPO}/contents/${FILES[k]}`, { message: msg, branch: GH_BRANCH, content: Buffer.from(body).toString('base64'), ...(cur.sha ? { sha: cur.sha } : {}) });
    if (r.status === 200 || r.status === 201) { cache[k] = { at: Date.now(), sha: r.json.content.sha, txt: body }; return { ok: true, n: ids.length, commit: ((r.json.commit || {}).sha || '').slice(0, 7), updated: now }; }
    log('GH save attempt', k, attempt, r.status, JSON.stringify(r.json).slice(0, 160)); if (r.status !== 409 && r.status !== 422) break;
  }
  return { ok: false, error: 'GitHub save failed — kept locally, try again' };
}
function cookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return o; }
function authed(req, url) { return cookies(req).k === ACCESS_KEY || req.headers['x-key'] === ACCESS_KEY || url.searchParams.get('k') === ACCESS_KEY; }
function send(res, code, body, type) { res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); }
function readBody(req) { return new Promise((resolve, reject) => { let b = ''; req.on('data', c => { b += c; if (b.length > 4e6) { reject(new Error('too big')); req.destroy(); } }); req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } }); }); }

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.searchParams.get('k')) {
      if (url.searchParams.get('k') === ACCESS_KEY) { res.writeHead(302, { 'Set-Cookie': `k=${encodeURIComponent(ACCESS_KEY)}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`, 'Location': url.pathname + (url.hash || '') }); return res.end(); }
      return send(res, 401, '<h2 style="font-family:system-ui;padding:2em">Wrong key.</h2>', 'text/html');
    }
    if (!authed(req, url)) { if (url.pathname.startsWith('/api/')) return send(res, 401, { error: 'unauthorized' }); return send(res, 401, '<div style="font-family:system-ui;padding:2em;max-width:420px"><h2>FFC Bible</h2><p>Private. Open the link Leila sent you (it contains the key).</p></div>', 'text/html'); }
    if (url.pathname === '/' || url.pathname === '/index.html') return send(res, 200, fs.readFileSync(INDEX, 'utf8'), 'text/html; charset=utf-8');
    const fresh = url.searchParams.has('fresh');
    if (url.pathname === '/bible') return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'bible.html'), 'utf8'), 'text/html; charset=utf-8');
    if (url.pathname === '/api/bible') return send(res, 200, (await load('bible', fresh, 60000)).txt, 'text/markdown; charset=utf-8');
    if (url.pathname === '/api/items') return send(res, 200, (await load('items', fresh, 60000)).txt);
    if (url.pathname === '/api/examples') return send(res, 200, (await load('examples', fresh, 60000)).txt);
    if (url.pathname === '/api/answers' && req.method === 'GET') { const a = await load('answers', fresh); return send(res, 200, a.txt); }
    if (url.pathname === '/api/edits' && req.method === 'GET') { const a = await load('edits', fresh); return send(res, 200, a.txt); }
    if (url.pathname === '/api/answers' && req.method === 'POST') { const b = await readBody(req); const r = await saveMap('answers', 'answers', b.answers, b.who); return send(res, r.ok ? 200 : 502, r); }
    if (url.pathname === '/api/edits' && req.method === 'POST') { const b = await readBody(req); const r = await saveMap('edits', 'edits', b.edits, b.who); return send(res, r.ok ? 200 : 502, r); }
    send(res, 404, { error: 'not found' });
  } catch (e) { log('ERR', e); send(res, 500, { error: String(e.message || e) }); }
}).listen(PORT, () => log(`ffc-bible on :${PORT} repo=${GH_REPO} gh=${GH_TOKEN ? 'on' : 'OFF(local)'}`));
