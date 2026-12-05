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
async function auth(id, key) {
  if (!id || !key) return null;
  const d = await Device.findOne({ devId: String(id).trim().toUpperCase() });
  return d && same(d.keyHash, hash(String(key).replace(/\s/g, '').toUpperCase())) ? d : null;
}

/* ---------- live state ---------- */
const agents = new Map(), viewers = new Map();
const policyOf = d => JSON.parse(JSON.stringify(d.toObject().policy || { apps: [], folders: [], sites: [] }));
const pub = d => ({ devId: d.devId, name: d.name, type: d.type, online: agents.has(d.devId), lastIp: d.lastIp, lastSeen: d.lastSeen, policy: policyOf(d) });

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
  for (const it of items) { const d = it && await auth(it.id, it.key); if (d) out.push(pub(d)); }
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

const out = path.join(__dirname, '../web/out');
if (fs.existsSync(out)) app.use(express.static(out));
app.use('/api', (q, s) => s.status(404).json({ error: 'Not found' }));

/* ---------- WebSocket relay (agent <-> viewers) ---------- */
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 * 1024 });
setInterval(() => wss.clients.forEach(c => c.readyState === 1 && c.ping()), 30000).unref();

wss.on('connection', (ws, req) => {
  let role, dev; const timer = setTimeout(() => ws.close(), 8000);
  ws.on('message', async (data, bin) => {
    try {
      if (!dev) {
        if (bin) return;
        const m = JSON.parse(data); if (m.t !== 'auth') return;
        const d = ['agent', 'view'].includes(m.role) ? await auth(m.id, m.key) : null;
        if (!d) { send(ws, { t: 'error', msg: 'Invalid ID or secret key' }); return ws.close(); }
        clearTimeout(timer); dev = d.devId; role = m.role;
        if (role === 'agent') {
          const old = agents.get(dev); if (old && old !== ws) old.close();
          agents.set(dev, ws); d.lastSeen = new Date(); d.lastIp = ip(req); await d.save();
          send(ws, { t: 'policy', policy: policyOf(d) });
          send(ws, { t: 'viewers', n: (viewers.get(dev) || new Set()).size });
          (viewers.get(dev) || []).forEach(v => send(v, { t: 'agent', online: true }));
        } else {
          if (!viewers.has(dev)) viewers.set(dev, new Set());
          viewers.get(dev).add(ws); send(ws, { t: 'ready', online: agents.has(dev) });
          const a = agents.get(dev); if (a) send(a, { t: 'viewers', n: viewers.get(dev).size });
        }
        return;
      }
      if (role === 'agent') {
        (viewers.get(dev) || []).forEach(v => { if (bin) { if (v.bufferedAmount < 2e6) send(v, data, true); } else send(v, data.toString()); });
      } else if (!bin) {
        const a = agents.get(dev); if (a) send(a, data.toString());
      }
    } catch (e) { /* ignore malformed messages */ }
  });
  ws.on('close', () => {
    clearTimeout(timer); if (!dev) return;
    if (role === 'agent' && agents.get(dev) === ws) { agents.delete(dev); (viewers.get(dev) || []).forEach(v => send(v, { t: 'agent', online: false })); }
    if (role === 'view') { const set = viewers.get(dev); if (set) set.delete(ws); const a = agents.get(dev); if (a) send(a, { t: 'viewers', n: set ? set.size : 0 }); }
  });
  ws.on('error', () => {});
});

/* ---------- start ---------- */
const PORT = process.env.PORT || 4000;
mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/freelock', { serverSelectionTimeoutMS: 8000 })
  .then(() => server.listen(PORT, () => console.log('FreeLock running on port ' + PORT)))
  .catch(e => { console.error('MongoDB connection failed: ' + e.message + '\nSet MONGODB_URI (Atlas free tier or docker compose up -d).'); process.exit(1); });
