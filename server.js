// FFC Setter Bible — decisions app. No deps. Answers persist as commits to GitHub (data/answers.json).
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path');

const PORT = process.env.PORT || 8790;
const ACCESS_KEY = process.env.ACCESS_KEY || 'dev';
const GH_TOKEN = process.env.GH_TOKEN || '';
const GH_REPO = process.env.GH_REPO || 'clawd1993-hue/ffc-bible-decisions';
const GH_BRANCH = process.env.GH_BRANCH || 'main';
const ANSWERS_REL = 'data/answers.json';
const LOCAL_ANSWERS = path.join(__dirname, ANSWERS_REL);
const ITEMS = path.join(__dirname, 'data', 'items.json');
const INDEX = path.join(__dirname, 'public', 'index.html');

const log = (...a) => console.log(new Date().toISOString(), ...a);

function gh(method, p, body) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: 'api.github.com', path: p, method,
      headers: {
        'Authorization': `Bearer ${GH_TOKEN}`, 'User-Agent': 'ffc-bible-decisions',
        'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {})
      }
    }, (res) => {
      let buf = ''; res.on('data', c => buf += c);
      res.on('end', () => { let j = null; try { j = JSON.parse(buf); } catch (e) { } resolve({ status: res.statusCode, json: j }); });
    });
    req.on('error', (e) => resolve({ status: 0, json: { error: String(e) } }));
    if (data) req.write(data); req.end();
  });
}

let cache = { at: 0, sha: null, data: null };
async function loadAnswers(force) {
  if (!GH_TOKEN) { try { return { sha: null, data: JSON.parse(fs.readFileSync(LOCAL_ANSWERS, 'utf8')) }; } catch (e) { return { sha: null, data: { updated: null, answers: {} } }; } }
  if (!force && Date.now() - cache.at < 4000 && cache.data) return cache;
  const r = await gh('GET', `/repos/${GH_REPO}/contents/${ANSWERS_REL}?ref=${GH_BRANCH}`);
  if (r.status === 200 && r.json && r.json.content) {
    const data = JSON.parse(Buffer.from(r.json.content.replace(/\n/g, ''), 'base64').toString('utf8'));
    cache = { at: Date.now(), sha: r.json.sha, data };
    try { fs.writeFileSync(LOCAL_ANSWERS, JSON.stringify(data, null, 1)); } catch (e) { }
    return cache;
  }
  if (r.status === 404) { cache = { at: Date.now(), sha: null, data: { updated: null, answers: {} } }; return cache; }
  log('GH load failed', r.status, JSON.stringify(r.json).slice(0, 200));
  if (cache.data) return cache;
  try { return { sha: null, data: JSON.parse(fs.readFileSync(LOCAL_ANSWERS, 'utf8')), stale: true }; } catch (e) { return { sha: null, data: { updated: null, answers: {} }, stale: true }; }
}

async function saveAnswers(patch, who) {
  const ids = Object.keys(patch || {});
  if (!ids.length) return { ok: true, n: 0 };
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await loadAnswers(true);
    const data = cur.data || { updated: null, answers: {} };
    data.answers = data.answers || {};
    const now = new Date().toISOString();
    for (const id of ids) {
      const prev = data.answers[id] || {};
      data.answers[id] = { ...prev, ...patch[id], ts: now, who: who || 'B' };
    }
    data.updated = now;
    const body = JSON.stringify(data, null, 1);
    try { fs.writeFileSync(LOCAL_ANSWERS, body); } catch (e) { }
    if (!GH_TOKEN) return { ok: true, n: ids.length, local: true };
    const msg = `${who || 'B'}: ${ids.length} answer${ids.length > 1 ? 's' : ''} — ${ids.slice(0, 6).join(', ')}${ids.length > 6 ? '…' : ''}`;
    const r = await gh('PUT', `/repos/${GH_REPO}/contents/${ANSWERS_REL}`, {
      message: msg, branch: GH_BRANCH, content: Buffer.from(body).toString('base64'), ...(cur.sha ? { sha: cur.sha } : {})
    });
    if (r.status === 200 || r.status === 201) {
      cache = { at: Date.now(), sha: r.json.content.sha, data };
      return { ok: true, n: ids.length, commit: (r.json.commit && r.json.commit.sha || '').slice(0, 7), updated: now };
    }
    log('GH save attempt', attempt, r.status, JSON.stringify(r.json).slice(0, 200));
    if (r.status !== 409 && r.status !== 422) break;
  }
  return { ok: false, error: 'GitHub save failed — answers kept locally, try again' };
}

let icache = { at: 0, txt: null };
async function loadItems(force) {
  if (GH_TOKEN && (force || Date.now() - icache.at > 60000 || !icache.txt)) {
    const r = await gh('GET', `/repos/${GH_REPO}/contents/data/items.json?ref=${GH_BRANCH}`);
    if (r.status === 200 && r.json && r.json.content) { icache = { at: Date.now(), txt: Buffer.from(r.json.content.replace(/\n/g, ''), 'base64').toString('utf8') }; try { fs.writeFileSync(ITEMS, icache.txt); } catch (e) { } }
    else log('GH items load failed', r.status);
  }
  if (icache.txt) return icache.txt;
  try { return fs.readFileSync(ITEMS, 'utf8'); } catch (e) { return '{"items":[]}'; }
}
function cookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return o; }
function authed(req, url) { return cookies(req).k === ACCESS_KEY || req.headers['x-key'] === ACCESS_KEY || url.searchParams.get('k') === ACCESS_KEY; }
function send(res, code, body, type) { res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); }
function readBody(req) { return new Promise((resolve, reject) => { let b = ''; req.on('data', c => { b += c; if (b.length > 2e6) { reject(new Error('too big')); req.destroy(); } }); req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } }); }); }

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.searchParams.get('k')) {
      if (url.searchParams.get('k') === ACCESS_KEY) {
        res.writeHead(302, { 'Set-Cookie': `k=${encodeURIComponent(ACCESS_KEY)}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`, 'Location': url.pathname });
        return res.end();
      }
      return send(res, 401, '<h2 style="font-family:system-ui;padding:2em">Wrong key.</h2>', 'text/html');
    }
    if (!authed(req, url)) {
      if (url.pathname.startsWith('/api/')) return send(res, 401, { error: 'unauthorized' });
      return send(res, 401, '<div style="font-family:system-ui;padding:2em;max-width:420px"><h2>FFC Bible — Decisions</h2><p>Private. Open the link Leila sent you (it contains the key).</p></div>', 'text/html');
    }
    if (url.pathname === '/' || url.pathname === '/index.html') return send(res, 200, fs.readFileSync(INDEX, 'utf8'), 'text/html; charset=utf-8');
    if (url.pathname === '/api/items') return send(res, 200, await loadItems(url.searchParams.has('fresh')));
    if (url.pathname === '/api/answers' && req.method === 'GET') { const a = await loadAnswers(url.searchParams.has('fresh')); return send(res, 200, { ...a.data, stale: !!a.stale }); }
    if (url.pathname === '/api/answers' && req.method === 'POST') { const body = await readBody(req); const r = await saveAnswers(body.answers, body.who); return send(res, r.ok ? 200 : 502, r); }
    send(res, 404, { error: 'not found' });
  } catch (e) { log('ERR', e); send(res, 500, { error: String(e.message || e) }); }
}).listen(PORT, () => log(`ffc-bible-decisions on :${PORT} repo=${GH_REPO} gh=${GH_TOKEN ? 'on' : 'OFF(local)'}`));
