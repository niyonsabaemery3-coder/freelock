const http = require('http'), path = require('path'), fs = require('fs'), crypto = require('crypto');
const express = require('express'), cors = require('cors'), mongoose = require('mongoose');
const { WebSocketServer } = require('ws');

/* ---------- helpers ---------- */
const AL = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rnd = n => Array.from(crypto.randomBytes(n), b => AL[b % AL.length]).join('');
const hash = k => crypto.createHash('sha256').update(String(k)).digest('hex');
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const ip = r => String(r.headers['x-forwarded-for'] || r.socket.remoteAddress || '').split(',')[0].trim();
const send = (ws, m, bin) => { if (ws.readyState === 1) ws.send(bin || typeof m === 'string' ? m : JSON.stringify(m), bin ? { binary: true } : undefined); };

/* ---------- database ---------- */
const entry = new mongoose.Schema({ n: String, on: { type: Boolean, default: true } }, { _id: false });
const Device = mongoose.model('Device', new mongoose.Schema({
  devId: { type: String, unique: true, index: true }, keyHash: String, name: String,
  type: { type: String, enum: ['phone', 'desktop'], default: 'desktop' }, lastSeen: Date, lastIp: String,
  policy: { apps: [entry], folders: [entry], sites: [entry] }
}));
const normId = id => String(id || '').trim().toUpperCase();
const find = id => Device.findOne({ devId: normId(id) });
async function auth(id, key) {
  if (!id || !key) return null;
  const d = await Device.findOne({ devId: String(id).trim().toUpperCase() });
  return d && same(d.keyHash, hash(String(key).replace(/\s/g, '').toUpperCase())) ? d : null;
}

/* ---------- live state ---------- */
const agents = new Map(), viewers = new Map();
const policyOf = d => JSON.parse(JSON.stringify(d.toObject().policy || { apps: [], folders: [], sites: [] }));
const pub = d => ({ devId: d.devId, name: d.name, type: d.type, online: agents.has(d.devId), lastIp: d.lastIp, lastSeen: d.lastSeen, policy: policyOf(d), access: 'key' });
/* ID only (no secret key): enough to ASK for a connection, never enough to read or change anything. */
const pubLite = d => ({ devId: d.devId, name: d.name, type: d.type, online: agents.has(d.devId), policy: { apps: [], folders: [], sites: [] }, access: 'request' });

/* ---------- REST ---------- */
const app = express();
app.set('trust proxy', 1);
app.use(cors(), express.json({ limit: '100kb' }));
const hits = new Map(); setInterval(() => hits.clear(), 60000).unref();
const limit = max => (q, s, n) => { const k = ip(q) + q.path, c = (hits.get(k) || 0) + 1; hits.set(k, c); c > max ? s.status(429).json({ error: 'Too many requests, wait a minute' }) : n(); };
const wrap = f => (q, s) => f(q, s).catch(e => { console.error(e); s.status(500).json({ error: 'Server error' }); });

app.get('/api/health', (q, s) => s.json({ ok: true, db: mongoose.connection.readyState === 1 }));

app.post('/api/register', limit(10), wrap(async (q, s) => {
  const name = String(q.body.name || '').trim().slice(0, 20) || 'Device', type = q.body.type === 'phone' ? 'phone' : 'desktop';
  const key = [rnd(4), rnd(4), rnd(4), rnd(4)].join('-'); let devId;
  do { devId = 'FL-' + rnd(4) + '-' + rnd(4); } while (await Device.exists({ devId }));
  await Device.create({ devId, keyHash: hash(key), name, type, lastIp: ip(q) });
  s.json({ devId, key });
}));

app.post('/api/devices/check', limit(120), wrap(async (q, s) => {
  const items = Array.isArray(q.body.items) ? q.body.items.slice(0, 50) : [], out = [];
  for (const it of items) {
    if (!it) continue;
    if (it.key) { const d = await auth(it.id, it.key); if (d) out.push(pub(d)); }
    else { const d = await find(it.id); if (d) out.push(pubLite(d)); }
  }
  s.json({ devices: out });
}));

app.put('/api/devices/:id/policy', limit(120), wrap(async (q, s) => {
  const d = await auth(q.params.id, q.body.key);
  if (!d) return s.status(401).json({ error: 'Invalid ID or secret key' });
  const p = q.body.policy || {}, clean = a => (Array.isArray(a) ? a : []).slice(0, 200).map(x => ({ n: String(x && x.n || '').trim().slice(0, 200), on: !!(x && x.on) })).filter(x => x.n);
  d.policy = { apps: clean(p.apps), folders: clean(p.folders), sites: clean(p.sites) };
  await d.save();
  const a = agents.get(d.devId); if (a) send(a, { t: 'policy', policy: policyOf(d) });
  s.json({ device: pub(d) });
}));


/* ---------- agent download (the link you give to a person) ---------- */
const AGENT_DIR = path.join(__dirname, '../agent');
const baseUrl = q => (process.env.PUBLIC_URL || (q.protocol + '://' + q.get('host'))).replace(/\/$/, '');
app.get('/agent/:f', (q, s) => (['agent.py', 'requirements.txt'].includes(q.params.f) ? s.type('text/plain').sendFile(path.join(AGENT_DIR, q.params.f)) : s.status(404).end()));
const installer = (name, type) => (q, s) => {
  const f = path.join(AGENT_DIR, 'installers', name);
  if (!fs.existsSync(f)) return s.status(404).end();
  const body = fs.readFileSync(f, 'utf8').replace(/__SERVER__/g, baseUrl(q)).replace(/\r?\n/g, name.endsWith('.bat') ? '\r\n' : '\n');
  s.set('Content-Disposition', 'attachment; filename="' + name.replace('setup', 'Setup') + '"').type(type).send(body);
};
app.get('/download/freelock-setup.bat', installer('freelock-setup.bat', 'application/octet-stream'));
app.get('/download/freelock-setup.sh', installer('freelock-setup.sh', 'text/x-shellscript'));
app.get('/download/freelock-setup.command', installer('freelock-setup.sh', 'application/octet-stream'));
const APK = path.join(AGENT_DIR, 'android', 'FreeLock.apk');
app.get('/download/FreeLock.apk', (q, s) => (fs.existsSync(APK) ? s.download(APK, 'FreeLock.apk') : s.status(404).type('text').send('The Android app is not uploaded yet. Build it (see README, "Android app") and put it at agent/android/FreeLock.apk.')));
app.get('/download', (q, s) => s.type('html').send(downloadPage(baseUrl(q), fs.existsSync(APK))));
function downloadPage(base, hasApk) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Download FreeLock</title>
<style>:root{color-scheme:light dark;--b:#4f46e5}body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:24px 16px;display:grid;place-items:center;min-height:100dvh}
main{max-width:480px;width:100%}h1{margin:0 0 4px}a.btn{display:block;margin:10px 0;padding:14px;border-radius:12px;background:var(--b);color:#fff;text-align:center;text-decoration:none;font-weight:600}
a.alt{background:transparent;color:var(--b);border:1px solid var(--b)}ol{padding-left:20px}small{opacity:.7}code{background:#8882;padding:1px 5px;border-radius:5px}</style></head><body><main>
<h1>FreeLock</h1><p>Install the FreeLock app on this computer. It sets up Python by itself, then shows this device's <b>ID</b> and <b>Secret key</b>.</p>
<a class="btn" id="main" href="/download/freelock-setup.bat">Download for Windows</a>
<a class="btn alt" href="/download/freelock-setup.command">Download for macOS</a>
<a class="btn alt" href="/download/freelock-setup.sh">Download for Linux</a>
${hasApk ? '<a class="btn alt" id="apk" href="/download/FreeLock.apk">Download for Android (APK)</a>' : '<small>Android app: not uploaded on this server yet.</small>'}
<ol><li>Open the downloaded file (Windows: double-click; macOS/Linux: <code>bash freelock-setup.sh</code>; Android: open the APK and allow "install unknown apps").</li><li>Wait 1-3 minutes. The FreeLock window opens.</li><li>Send the <b>Device ID</b> (and the <b>Secret key</b> if you want to allow direct access) to the person managing this device.</li></ol>
<small>Server: ${base.replace(/[<>&"]/g, '')}</small></main>
<script>var u=navigator.userAgent,m=document.getElementById('main'),k=document.getElementById('apk');if(/Android/.test(u)&&k){m.href=k.href;m.textContent=k.textContent;k.remove()}else if(/Mac/.test(u)){m.href='/download/freelock-setup.command';m.textContent='Download for macOS'}else if(/Linux/.test(u)&&!/Android/.test(u)){m.href='/download/freelock-setup.sh';m.textContent='Download for Linux'}</script></body></html>`;
}

const out = path.join(__dirname, '../web/out');
if (fs.existsSync(out)) app.use(express.static(out));
app.use('/api', (q, s) => s.status(404).json({ error: 'Not found' }));

/* ---------- WebSocket relay (agent <-> viewers) ----------
   A viewer only gets the screen / can only send input after it is GRANTED:
   - with the secret key  -> granted at once (unless the device owner turned on "always ask")
   - with the ID only     -> the agent shows a popup, the device owner presses Accept or Deny */
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 * 1024 });
setInterval(() => wss.clients.forEach(c => c.readyState === 1 && c.ping()), 30000).unref();

const meta = new Map(), pend = new Map();             // meta: dev -> { approve }, pend: rid -> viewer ws
const granted = dev => [...(viewers.get(dev) || [])].filter(v => v.ok);
const tellAgent = dev => { const a = agents.get(dev); if (a) send(a, { t: 'viewers', n: granted(dev).length, ips: granted(dev).map(v => v.ip) }); };
const deny = (v, why) => { if (v.rid) pend.delete(v.rid); v.rid = null; v.ok = false; send(v, { t: 'consent', ok: false, why }); };
function ask(dev, v) {
  const a = agents.get(dev); if (!a) return send(v, { t: 'agent', online: false });
  if (v.keyed && !(meta.get(dev) || {}).approve) { v.ok = true; send(v, { t: 'consent', ok: true }); return tellAgent(dev); }
  if (v.rid) return;
  if ([...pend.values()].filter(x => x.dev === dev).length >= 3) return deny(v, 'busy');
  const rid = rnd(8); v.rid = rid; pend.set(rid, v);
  send(a, { t: 'request', rid, ip: v.ip, keyed: v.keyed }); send(v, { t: 'waiting' });
  setTimeout(() => { if (v.rid === rid) { const a2 = agents.get(dev); if (a2) send(a2, { t: 'cancel', rid }); deny(v, 'timeout'); } }, 60000).unref();
}

wss.on('connection', (ws, req) => {
  let role, dev; ws.ip = ip(req); ws.ok = false; ws.rid = null;
  const timer = setTimeout(() => ws.close(), 8000);
  ws.on('message', async (data, bin) => {
    try {
      if (!dev) {
        if (bin) return;
        const m = JSON.parse(data); if (m.t !== 'auth' || !['agent', 'view'].includes(m.role)) return;
        let d, keyed = !!m.key;
        if (m.role === 'agent') d = await auth(m.id, m.key);
        else d = keyed ? await auth(m.id, m.key) : await find(m.id);      // viewer: key optional
        if (!d) { send(ws, { t: 'error', msg: keyed || m.role === 'agent' ? 'Invalid ID or secret key' : 'Unknown device ID' }); return ws.close(); }
        clearTimeout(timer); dev = d.devId; role = m.role; ws.keyed = keyed; ws.dev = dev;
        if (role === 'agent') {
          const old = agents.get(dev); if (old && old !== ws) old.close();
          agents.set(dev, ws); meta.set(dev, { approve: !!m.approve }); d.lastSeen = new Date(); d.lastIp = ws.ip; await d.save();
          send(ws, { t: 'policy', policy: policyOf(d) });
          tellAgent(dev);
          (viewers.get(dev) || []).forEach(v => { send(v, { t: 'agent', online: true }); ask(dev, v); });
        } else {
          if (!viewers.has(dev)) viewers.set(dev, new Set());
          viewers.get(dev).add(ws); send(ws, { t: 'ready', online: agents.has(dev), access: keyed ? 'key' : 'request' });
          if (agents.has(dev)) ask(dev, ws);
        }
        return;
      }
      if (role === 'agent') {
        if (bin) { granted(dev).forEach(v => { if (v.bufferedAmount < 2e6) send(v, data, true); }); return; }
        const m = JSON.parse(data.toString());
        if (m.t === 'answer') { const v = pend.get(m.rid); if (!v || v.dev !== dev) return; pend.delete(m.rid); v.rid = null; v.ok = !!m.ok; send(v, { t: 'consent', ok: v.ok, why: v.ok ? undefined : 'denied' }); tellAgent(dev); }
        else if (m.t === 'cfg') meta.set(dev, { approve: !!m.approve });
        else if (m.t === 'end') { granted(dev).forEach(v => deny(v, 'ended')); tellAgent(dev); }
        else granted(dev).forEach(v => send(v, data.toString()));
      } else if (!bin && ws.ok) {
        const a = agents.get(dev); if (a) send(a, data.toString());
      }
    } catch (e) { /* ignore malformed messages */ }
  });
  ws.on('close', () => {
    clearTimeout(timer); if (!dev) return;
    if (ws.rid) { const a = agents.get(dev); if (a) send(a, { t: 'cancel', rid: ws.rid }); pend.delete(ws.rid); }
    if (role === 'agent' && agents.get(dev) === ws) {
      agents.delete(dev); meta.delete(dev);
      (viewers.get(dev) || []).forEach(v => { v.ok = false; if (v.rid) pend.delete(v.rid); v.rid = null; send(v, { t: 'agent', online: false }); });
    }
    if (role === 'view') { const set = viewers.get(dev); if (set) set.delete(ws); tellAgent(dev); }
  });
  ws.on('error', () => {});
});

/* ---------- start ---------- */
const PORT = process.env.PORT || 4000;
mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/freelock', { serverSelectionTimeoutMS: 8000 })
  .then(() => server.listen(PORT, () => console.log('FreeLock running on port ' + PORT)))
  .catch(e => { console.error('MongoDB connection failed: ' + e.message + '\nSet MONGODB_URI (Atlas free tier or docker compose up -d).'); process.exit(1); });
