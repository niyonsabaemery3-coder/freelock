const http = require('http'), path = require('path'), fs = require('fs'), crypto = require('crypto');
const express = require('express'), cors = require('cors'), mongoose = require('mongoose');
const { WebSocketServer } = require('ws');
const compression = require('compression');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

/* ---------- helpers ---------- */
const AL = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rnd = n => Array.from(crypto.randomBytes(n), b => AL[b % AL.length]).join('');
const hash = k => crypto.createHash('sha256').update(String(k)).digest('hex');
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const ip = r => String(r.headers['x-forwarded-for'] || r.socket.remoteAddress || '').split(',')[0].trim();
const send = (ws, m, bin) => { if (ws.readyState === 1) ws.send(bin || typeof m === 'string' ? m : JSON.stringify(m), bin ? { binary: true } : undefined); };

/* ---------- database ---------- */
const entry = new mongoose.Schema({ n: String, p: String, on: { type: Boolean, default: true } }, { _id: false });
const User = mongoose.model('User', new mongoose.Schema({
  email: { type: String, unique: true, index: true }, name: String, pw: String, googleId: { type: String, index: true, sparse: true },
  lock: { mode: { type: String, default: 'none' }, salt: String, hash: String, fp: { type: Boolean, default: false }, always: { type: Boolean, default: false }, relock: { type: Number, default: 15 } },   // always = protection is enforced (anti-tamper, status reported); relock = seconds an app stays open after leaving it
  global: { apps: [entry], folders: [entry], sites: [entry] },       // rules for ALL devices of the account (also devices that join later)   // the code people must type to open a locked app
  groups: [{ _id: false, id: String, name: String, ids: [String] }],
  admins: [{ _id: false, email: String, name: String, perms: { lock: { type: Boolean, default: false }, remote: { type: Boolean, default: false } }, addedAt: { type: Date, default: Date.now } }]   // other people allowed to manage this account, each with their own login and limited permissions
}, { timestamps: true }));
const Device = mongoose.model('Device', new mongoose.Schema({
  devId: { type: String, unique: true, index: true }, keyHash: String, name: String,
  owner: { type: mongoose.Schema.Types.ObjectId, index: true },
  type: { type: String, enum: ['phone', 'desktop'], default: 'desktop' }, lastSeen: Date, lastIp: String,
  policy: { apps: [entry], folders: [entry], sites: [entry] },
  inventory: { apps: [{ _id: false, n: String, p: String, i: String }], folders: [String] }   // i = the app's real icon (small PNG, base64)     // what is installed / stored on the device (reported by the device)
}));

/* ---------- accounts: password hashing + signed tokens (no extra libraries) ---------- */
const hashPw = async pw => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + (await scrypt(pw, salt, 32)).toString('hex'); };
const checkPw = async (pw, st) => { const [salt, h] = String(st || '').split(':'); return !!(salt && h) && same((await scrypt(pw, salt, 32)).toString('hex'), h); };
const SECRET = process.env.JWT_SECRET || hash('freelock:' + (process.env.MONGODB_URI || 'local'));
if (!process.env.JWT_SECRET) console.warn('Tip: set JWT_SECRET to a long random text on your server (keeps logins safe).');
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const mac = t => crypto.createHmac('sha256', SECRET).update(t).digest('base64url');
const sign = uid => { const t = b64({ uid: String(uid), exp: Date.now() + 90 * 864e5 }); return t + '.' + mac(t); };
const verify = tok => {
  try { const [t, m] = String(tok || '').split('.'); if (!t || !m || !same(mac(t), m)) return null; const o = JSON.parse(Buffer.from(t, 'base64url')); return o.exp > Date.now() ? o.uid : null; } catch { return null; }
};
const needUser = (q, s, n) => { const uid = verify((q.headers.authorization || '').replace(/^Bearer /, '')); if (!uid) return s.status(401).json({ error: 'Please log in again' }); q.uid = uid; n(); };
/* Which account is being managed, and what the logged-in person may do there:
   - their own account -> everything
   - someone else's account, because that person added them under Settings > Admins -> only the permissions (lock / remote) they were given, and never the lock code, other admins, billing-level things, or adding/removing devices. */
const resolveScope = async (uid, ownerParam) => {
  if (!ownerParam || String(ownerParam) === String(uid)) return { ownerId: String(uid), role: 'owner', perms: { lock: true, remote: true, settings: true } };
  const [owner, me] = await Promise.all([User.findById(ownerParam).select('admins email name').lean(), User.findById(uid).select('email').lean()]);
  if (!owner || !me) return null;
  const a = (owner.admins || []).find(x => x.email === me.email);
  if (!a || (!a.perms.lock && !a.perms.remote)) return null;
  return { ownerId: String(owner._id), ownerEmail: owner.email, ownerName: owner.name, role: 'admin', perms: { lock: !!a.perms.lock, remote: !!a.perms.remote, settings: false } };
};
const scope = (...need) => (q, s, n) => {
  resolveScope(q.uid, q.query.as || q.body.as).then(sc => {
    if (!sc) return s.status(403).json({ error: 'You do not manage this account' });
    if (need.length && !need.some(p => sc.perms[p])) return s.status(403).json({ error: 'You are not allowed to do this' });
    q.scope = sc; n();
  }).catch(e => { console.error(e); s.status(500).json({ error: 'The server had a problem. Try again in a moment.' }); });
};
const LOCK_ITER = 20000;
const lockOf = u => (u && u.lock && u.lock.hash && u.lock.mode !== 'none' ? { mode: u.lock.mode, salt: u.lock.salt, hash: u.lock.hash, iter: LOCK_ITER, fp: !!u.lock.fp, always: !!u.lock.always, relock: Number.isFinite(u.lock.relock) ? u.lock.relock : 15 } : null);
const cleanEmail = e => String(e || '').trim().toLowerCase().slice(0, 120);
const okEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const normId = id => String(id || '').trim().toUpperCase();
const find = id => Device.findOne({ devId: normId(id) });
async function auth(id, key) {
  if (!id || !key) return null;
  const d = await Device.findOne({ devId: String(id).trim().toUpperCase() });
  return d && same(d.keyHash, hash(String(key).replace(/\s/g, '').toUpperCase())) ? d : null;
}

/* ---------- live state ---------- */
const agents = new Map(), viewers = new Map();
const plain = d => (d.toObject ? d.toObject() : d);
const policyOf = (d, user) => {
  const p = plain(d).policy || {}, g = (user && plain(user).global) || {};
  const m = (a, ga) => { const own = (a || []).map(x => ({ n: x.n, p: x.p || '', on: x.on })), seen = new Set(own.map(x => x.n.toLowerCase()));
    return own.concat((ga || []).filter(x => !seen.has(x.n.toLowerCase())).map(x => ({ n: x.n, p: x.p || '', on: x.on, all: true }))); };      // all = comes from the account-wide rules
  return { apps: m(p.apps, g.apps), folders: m(p.folders, g.folders), sites: m(p.sites, g.sites), lock: lockOf(user) };
};
const ownerOf = d => (d.owner ? User.findById(d.owner).lean() : null);
const pushPolicy = async d => { const a = agents.get(d.devId); if (a) send(a, { t: 'policy', policy: policyOf(d, await ownerOf(d)) }); };
const pub = d => { const o = plain(d); return { devId: o.devId, name: o.name, type: o.type, online: agents.has(o.devId), lastIp: o.lastIp, lastSeen: o.lastSeen, policy: policyOf(o), access: 'key', prot: (meta.get(o.devId) || {}).prot || null, nApps: (o.inventory && o.inventory.apps || []).length, nFolders: (o.inventory && o.inventory.folders || []).length }; };
/* ID only (no secret key): enough to ASK for a connection, never enough to read or change anything. */
const pubLite = d => ({ devId: d.devId, name: d.name, type: d.type, online: agents.has(d.devId), policy: { apps: [], folders: [], sites: [] }, access: 'request' });

/* ---------- REST ---------- */
const app = express();
app.set('trust proxy', 1);
app.use(compression(), cors(), express.json({ limit: '100kb' }));
const hits = new Map(); setInterval(() => hits.clear(), 60000).unref();
const limit = max => (q, s, n) => { const k = ip(q) + q.path, c = (hits.get(k) || 0) + 1; hits.set(k, c); c > max ? s.status(429).json({ error: 'Too many requests, wait a minute' }) : n(); };
const wrap = f => (q, s) => f(q, s).catch(e => { console.error(e); s.status(500).json({ error: 'The server had a problem. Try again in a moment. If it keeps happening, check that the database (MongoDB) is running.' }); });

app.get('/api/health', (q, s) => s.json({ ok: true, db: mongoose.connection.readyState === 1 }));

app.post('/api/register', limit(10), wrap(async (q, s) => {
  const uid = verify((q.headers.authorization || '').replace(/^Bearer /, ''));      // a device that logs in with the owner's account joins that account by itself
  const name = String(q.body.name || '').trim().slice(0, 20) || 'Device', type = q.body.type === 'phone' ? 'phone' : 'desktop';
  const key = [rnd(4), rnd(4), rnd(4), rnd(4)].join('-'); let devId;
  do { devId = 'FL-' + rnd(4) + '-' + rnd(4); } while (await Device.exists({ devId }));
  await Device.create({ devId, keyHash: hash(key), name, type, lastIp: ip(q), owner: uid || undefined });
  s.json({ devId, key });
}));

/* ---------- accounts ---------- */
const session = u => ({ token: sign(u._id), user: { email: u.email, name: u.name } });
app.get('/api/config', (q, s) => s.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || '' }));
app.post('/api/auth/signup', limit(8), wrap(async (q, s) => {
  const email = cleanEmail(q.body.email), pw = String(q.body.password || '');
  if (!okEmail(email)) return s.status(400).json({ error: 'Enter a valid email' });
  if (pw.length < 6) return s.status(400).json({ error: 'Password must have at least 6 characters' });
  if (await User.exists({ email })) return s.status(409).json({ error: 'This email already has an account. Log in instead.' });
  s.json(session(await User.create({ email, name: String(q.body.name || email.split('@')[0]).slice(0, 40), pw: await hashPw(pw) })));
}));
app.post('/api/auth/login', limit(15), wrap(async (q, s) => {
  const u = await User.findOne({ email: cleanEmail(q.body.email) });
  if (!u || !u.pw || !(await checkPw(String(q.body.password || ''), u.pw))) return s.status(401).json({ error: 'Wrong email or password' });
  s.json(session(u));
}));
app.post('/api/auth/google', limit(15), wrap(async (q, s) => {
  const cid = process.env.GOOGLE_CLIENT_ID;
  if (!cid) return s.status(501).json({ error: 'Google sign-in is not set up on this server (GOOGLE_CLIENT_ID)' });
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(String(q.body.credential || ''))).catch(() => null);
  const g = r && r.ok ? await r.json() : null;
  if (!g || g.aud !== cid || String(g.email_verified) !== 'true') return s.status(401).json({ error: 'Google sign-in failed' });
  const email = cleanEmail(g.email);
  let u = await User.findOne({ $or: [{ googleId: g.sub }, { email }] });
  if (!u) u = await User.create({ email, name: g.name || email.split('@')[0], googleId: g.sub });
  else if (!u.googleId) { u.googleId = g.sub; await u.save(); }
  s.json(session(u));
}));

/* everything the web app needs in ONE request */
const gl = (u, k) => ((u.global || {})[k] || []).map(x => ({ n: x.n, p: x.p || '', on: x.on }));
app.get('/api/me', needUser, scope(), wrap(async (q, s) => {
  const [u, ds] = await Promise.all([User.findById(q.scope.ownerId).lean(), Device.find({ owner: q.scope.ownerId }).sort({ createdAt: 1 }).select('-keyHash -inventory.apps.i').lean()]);
  if (!u) return s.status(401).json({ error: 'Please log in again' });
  s.json({ user: { email: u.email, name: u.name, lock: { mode: (u.lock || {}).mode || 'none', fp: !!(u.lock || {}).fp, always: !!(u.lock || {}).always, relock: Number.isFinite((u.lock || {}).relock) ? u.lock.relock : 15, set: !!lockOf(u) } }, scope: q.scope, latest: { apk: (apkInfo() || {}).code || 0, agent: (agentInfo() || {}).ver || 0 }, global: { apps: gl(u, 'apps'), folders: gl(u, 'folders'), sites: gl(u, 'sites') }, groups: q.scope.role === 'owner' ? (u.groups || []) : [], devices: ds.map(pub) });
}));

/* accounts the logged-in person can manage: their own, plus any they were added to as an admin */
app.get('/api/accounts', needUser, wrap(async (q, s) => {
  const me = await User.findById(q.uid).select('email name').lean(); if (!me) return s.status(401).json({ error: 'Please log in again' });
  const others = await User.find({ 'admins.email': me.email }).select('name email admins').lean();
  s.json({ accounts: [{ id: String(me._id), name: me.name, email: me.email, self: true, perms: { lock: true, remote: true, settings: true } }]
    .concat(others.map(o => ({ id: String(o._id), name: o.name, email: o.email, self: false, perms: (o.admins.find(a => a.email === me.email) || {}).perms || {} }))) });
}));

/* the people this account owner has given access to (owner only) */
app.get('/api/admins', needUser, wrap(async (q, s) => {
  const u = await User.findById(q.uid).select('admins').lean(); if (!u) return s.status(401).json({ error: 'Please log in again' });
  s.json({ admins: (u.admins || []).map(a => ({ email: a.email, perms: a.perms, addedAt: a.addedAt })) });
}));
app.put('/api/admins', needUser, limit(30), wrap(async (q, s) => {
  const email = cleanEmail(q.body.email); if (!okEmail(email)) return s.status(400).json({ error: 'Enter a valid email' });
  const u = await User.findById(q.uid); if (!u) return s.status(401).json({ error: 'Please log in again' });
  if (email === cleanEmail(u.email)) return s.status(400).json({ error: "That's your own email" });
  const perms = { lock: !!q.body.lock, remote: !!q.body.remote }; if (!perms.lock && !perms.remote) return s.status(400).json({ error: 'Choose at least one permission' });
  u.admins = (u.admins || []).filter(a => a.email !== email); u.admins.push({ email, perms }); u.markModified('admins'); await u.save();
  s.json({ ok: true });
}));
app.delete('/api/admins/:email', needUser, wrap(async (q, s) => {
  const email = cleanEmail(q.params.email), u = await User.findById(q.uid); if (!u) return s.status(401).json({ error: 'Please log in again' });
  u.admins = (u.admins || []).filter(a => a.email !== email); u.markModified('admins'); await u.save(); s.json({ ok: true });
}));
app.get('/api/inventory', needUser, scope(), wrap(async (q, s) => {
  const ds = await Device.find({ owner: q.scope.ownerId }).select('devId inventory.folders').lean(), out = {};
  ds.forEach(d => { out[d.devId] = d.inventory || { apps: [], folders: [] }; });
  s.json(out);
}));
app.put('/api/groups', needUser, scope('settings'), limit(60), wrap(async (q, s) => {
  const gs = (Array.isArray(q.body.groups) ? q.body.groups : []).slice(0, 50).map(g => ({ id: String(g.id || '').slice(0, 30), name: String(g.name || '').slice(0, 20), ids: (g.ids || []).map(String).slice(0, 200) })).filter(g => g.id && g.name);
  await User.updateOne({ _id: q.scope.ownerId }, { $set: { groups: gs } }); s.json({ ok: true });
}));
/* the code (PIN or password) people must type to open a locked app / folder / website; pushed to every device of the account */
app.put('/api/lock-code', needUser, scope('settings'), limit(30), wrap(async (q, s) => {
  const mode = ['none', 'pin', 'password', 'pattern'].includes(q.body.mode) ? q.body.mode : 'none', code = String(q.body.code || '');
  const u = await User.findById(q.scope.ownerId); if (!u) return s.status(401).json({ error: 'Please log in again' });
  if (mode === 'pin' && !/^\d{4,8}$/.test(code)) return s.status(400).json({ error: 'PIN must be 4 to 8 digits' });
  if (mode === 'password' && code.length < 4) return s.status(400).json({ error: 'Password must have at least 4 characters' });
  if (mode === 'pattern' && !/^[0-8](-[0-8]){3,8}$/.test(code) || mode === 'pattern' && new Set(code.split('-')).size !== code.split('-').length) return s.status(400).json({ error: 'Pattern: join at least 4 different dots' });
  const always = !!q.body.always, relock = [0, 15, 60, 300].includes(Number(q.body.relock)) ? Number(q.body.relock) : 15;
  if (mode === 'none') u.lock = { mode: 'none', fp: false, always: false, relock: 15 };
  else if (!code && u.lock && u.lock.hash && u.lock.mode === mode) { u.lock.fp = !!q.body.fp; u.lock.always = always; u.lock.relock = relock; u.markModified('lock'); }     // only the options changed: keep the saved code
  else { if (!code) return s.status(400).json({ error: 'Enter the new code' }); const salt = crypto.randomBytes(12).toString('hex'); u.lock = { mode, salt, hash: crypto.pbkdf2Sync(code, salt, LOCK_ITER, 32, 'sha256').toString('hex'), fp: !!q.body.fp, always, relock }; }
  await u.save();
  (await Device.find({ owner: q.scope.ownerId })).forEach(d => { const a = agents.get(d.devId); if (a) send(a, { t: 'policy', policy: policyOf(d, u) }); });
  s.json({ ok: true });
}));
/* put a device that already exists (ID + secret key) into this account */
app.post('/api/devices/claim', needUser, scope('settings'), limit(30), wrap(async (q, s) => {
  const d = await auth(q.body.id, q.body.key); if (!d) return s.status(401).json({ error: 'Wrong ID or secret key' });
  if (d.owner && String(d.owner) !== String(q.scope.ownerId)) return s.status(409).json({ error: 'This device already belongs to another account' });
  d.owner = q.scope.ownerId; await d.save(); await pushPolicy(d); s.json({ device: pub(d) });
}));
app.delete('/api/devices/:id', needUser, scope('settings'), wrap(async (q, s) => {
  const d = await find(q.params.id); if (!d || String(d.owner) !== String(q.scope.ownerId)) return s.status(404).json({ error: 'Device not found' });
  d.owner = undefined; await d.save(); await pushPolicy(d); s.json({ ok: true });
}));
/* lock / unlock ONE item (app, folder or website) on a chosen set of devices, in one request: set = { devId: true|false|null(remove) } */
app.post('/api/lock', needUser, scope('lock'), limit(120), wrap(async (q, s) => {
  const kind = ['apps', 'folders', 'sites'].includes(q.body.kind) ? q.body.kind : null, n = String(q.body.n || '').trim().slice(0, 200), pth = String(q.body.p || '').slice(0, 260), set = q.body.set || {};
  if (!kind || !n) return s.status(400).json({ error: 'Missing item' });
  if (q.body.all !== undefined) {      // rule for ALL devices of the account, also devices added later: all = true | false | null (remove)
    const u = await User.findById(q.scope.ownerId); if (!u) return s.status(401).json({ error: 'Please log in again' });
    const list = ((u.global || {})[kind] || []).filter(x => x.n.toLowerCase() !== n.toLowerCase()); if (q.body.all !== null) list.push({ n, p: pth, on: !!q.body.all });
    u.global = { apps: u.global && u.global.apps || [], folders: u.global && u.global.folders || [], sites: u.global && u.global.sites || [] }; u.global[kind] = list; u.markModified('global'); await u.save();
    (await Device.find({ owner: q.scope.ownerId })).forEach(d => { const a = agents.get(d.devId); if (a) send(a, { t: 'policy', policy: policyOf(d, u) }); });
    if (!Object.keys(set).length) return s.json({ ok: true, global: true });
  }
  const ids = Object.keys(set).slice(0, 100), ds = await Device.find({ owner: q.scope.ownerId, devId: { $in: ids } }).select('-inventory.apps.i');
  await Promise.all(ds.map(async d => {
    const list = (d.policy[kind] || []).filter(x => x.n.toLowerCase() !== n.toLowerCase()), v = set[d.devId];
    if (v !== null) list.push({ n, p: pth, on: !!v });
    d.policy[kind] = list; d.markModified('policy'); await d.save(); await pushPolicy(d);
  }));
  s.json({ ok: true, changed: ds.length });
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
  const p = q.body.policy || {}, clean = a => (Array.isArray(a) ? a : []).slice(0, 200).map(x => ({ n: String(x && x.n || '').trim().slice(0, 200), p: String(x && x.p || '').slice(0, 260), on: !!(x && x.on) })).filter(x => x.n);
  d.policy = { apps: clean(p.apps), folders: clean(p.folders), sites: clean(p.sites) };
  await d.save(); await pushPolicy(d);
  s.json({ device: pub(d) });
}));



/* ---------- the real apps of one device, in pages (first 8, then more while scrolling) ----------
   The device sends its installed apps once, with their real icons. They are kept sorted in memory (the "index"),
   so every page / search answers at once without reading the big database document again. */
const invCache = new Map(), invMeta = new Map();      // invMeta: devId -> { err } the last problem the device reported while reading its apps
const BROWSER = /chrome|edge|firefox|opera|brave|safari|vivaldi|browser|duckduckgo|samsung internet/;
const keyed = a => a.map(x => ({ n: x.n, p: x.p || '', i: x.i || '', k: x.n.toLowerCase() })).sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : 0));
const appsOf = async devId => {
  let c = invCache.get(devId);
  if (!c) { const d = await Device.findOne({ devId }).select('inventory.apps').lean(); c = keyed((d && d.inventory && d.inventory.apps) || []); invCache.set(devId, c); }
  return c;
};
/* Admins (ADMIN_EMAILS) may SEE which devices exist. Connecting still needs each device's own secret key. */
app.get('/api/admin/devices', needUser, limit(120), wrap(async (q, s) => {
  const uid = verify((q.headers.authorization || '').replace(/^Bearer /, '')), me = await User.findById(uid).select('email').lean();
  const allowed = String(process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
  if (!me || !allowed.includes(String(me.email).toLowerCase())) return s.status(403).json({ error: 'Only an administrator can see this list' });
  const list = await Device.find({}).select('devId name type').limit(500).lean();
  s.json({ items: list.map(d => ({ devId: d.devId, name: d.name || 'Device', type: d.type, online: agents.has(d.devId) })) });
}));
const badKeys = new Map();   // wrong secret keys per address, cleared every 15 minutes
setInterval(() => badKeys.clear(), 9e5).unref();
app.get('/api/devices/:id/apps', needUser, scope(), limit(400), wrap(async (q, s) => {
  const d = await Device.findOne({ devId: normId(q.params.id), owner: q.scope.ownerId }).select('devId policy').lean();
  if (!d) return s.status(404).json({ error: 'Device not found' });
  const all = await appsOf(d.devId), term = String(q.query.q || '').trim().toLowerCase().slice(0, 60);
  const own = ((d.policy || {}).apps || []), us = await User.findById(q.scope.ownerId).select('global').lean();
  const on = new Set([...(((us || {}).global || {}).apps || []), ...own].filter(x => x.on).map(x => x.n.toLowerCase()));      // the device's own locks + the all-devices locks
  let rows = q.query.kind === 'browsers' ? all.filter(a => BROWSER.test(a.k)) : term ? all.filter(a => a.k.includes(term)) : all;
  if (q.query.show === 'locked') rows = rows.filter(a => on.has(a.k));
  const offset = Math.max(0, parseInt(q.query.offset) || 0), lim = Math.min(40, Math.max(1, parseInt(q.query.limit) || 8));
  const mt = meta.get(d.devId) || {}, im = invMeta.get(d.devId) || {};
  s.json({ state: { online: agents.has(d.devId), ver: mt.v || 0, err: im.err || '', total: all.length }, total: rows.length, next: offset + lim < rows.length ? offset + lim : null, items: rows.slice(offset, offset + lim).map(a => ({ n: a.n, p: a.p, i: a.i, on: on.has(a.k) })) });
}));

/* the icons are sent after the app names, in small pieces; the website asks here for the ones it is still missing */
app.post('/api/devices/:id/icons', needUser, scope(), limit(400), wrap(async (q, s) => {
  const d = await Device.findOne({ devId: normId(q.params.id), owner: q.scope.ownerId }).select('devId').lean();
  if (!d) return s.status(404).json({ error: 'Device not found' });
  const all = await appsOf(d.devId), want = new Set((Array.isArray(q.body.names) ? q.body.names : []).slice(0, 40).map(x => String(x).toLowerCase())), map = {};
  all.forEach(a => { if (a.i && want.has(a.k)) map[a.n] = a.i; });
  s.json({ map });
}));
let persistT = new Map();
const persistApps = dev => { clearTimeout(persistT.get(dev)); persistT.set(dev, setTimeout(() => { const c = invCache.get(dev); if (c) Device.updateOne({ devId: dev }, { $set: { 'inventory.apps': c.map(({ n, p, i }) => ({ n, p, i })) } }).catch(() => {}); }, 4000)); };

/* ---------- manager tools: browse a device's storage, open a locked item for a while ---------- */
const fsPend = new Map();
const ownedOnline = async (q, s) => {
  const d = await find(q.params.id); if (!d || String(d.owner) !== String(q.scope.ownerId)) { s.status(404).json({ error: 'Device not found' }); return null; }
  const a = agents.get(d.devId); if (!a) { s.status(409).json({ error: 'This device is offline. Open FreeLock on it and check that it has internet, then try again.' }); return null; }
  return a;
};
app.post('/api/devices/:id/fs', needUser, scope('remote'), limit(240), wrap(async (q, s) => {
  const a = await ownedOnline(q, s); if (!a) return;
  const rid = rnd(8), dev = normId(q.params.id);
  fsPend.set(rid, { dev, res: s, t: setTimeout(() => { if (fsPend.delete(rid)) s.status(504).json({ error: 'The device is connected but did not answer. Open FreeLock on it (it may be closed, frozen or stopped by battery saver) and check its internet, then press Try again.' }); }, 12000) });
  send(a, { t: 'fs', rid, path: String(q.body.path || '').slice(0, 500), get: q.body.get === true, del: q.body.del === true && !!q.scope.perms.settings, run: q.scope.perms.settings && ['open', 'with'].includes(q.body.run) ? q.body.run : undefined, put: q.scope.perms.settings && typeof q.body.put === 'string' ? q.body.put : undefined, op: q.scope.perms.settings && ['mkdir', 'rename', 'copy', 'move'].includes(q.body.op) ? q.body.op : undefined, to: String(q.body.to || '').slice(0, 500) });
}));
app.post('/api/devices/:id/rescan', needUser, scope('lock'), limit(30), wrap(async (q, s) => {
  const a = await ownedOnline(q, s); if (!a) return;
  invMeta.delete(normId(q.params.id)); send(a, { t: 'scan', icons: true }); s.json({ ok: true });
}));
app.post('/api/devices/:id/allow', needUser, scope('lock', 'remote'), limit(120), wrap(async (q, s) => {
  const a = await ownedOnline(q, s); if (!a) return;
  const kind = ['apps', 'folders', 'sites'].includes(q.body.kind) ? q.body.kind : null, n = String(q.body.n || '').trim().slice(0, 200);
  if (!kind || !n) return s.status(400).json({ error: 'Missing item' });
  send(a, { t: 'allow', kind, n, secs: Math.min(1440, Math.max(1, Number(q.body.minutes) || 10)) * 60 });
  s.json({ ok: true });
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
app.get('/download/FreeLock.apk', (q, s) => (fs.existsSync(APK) ? s.download(APK, 'FreeLock.apk') : s.status(404).type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:16px/1.5 system-ui,sans-serif;padding:24px;max-width:480px;margin:auto"><h2>Android app not uploaded yet</h2><p>The owner of this server must build the app (GitHub &gt; Actions &gt; Build Android APK) and put <code>FreeLock.apk</code> + <code>version.json</code> in <code>agent/android/</code>, then redeploy.</p><p><a href="/download">Back</a></p>')));
/* ---------- updates: what is the newest version? (phones and computers ask this, then offer "Update now") ---------- */
let apkSha = { m: 0, v: '' };
const apkInfo = () => {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(AGENT_DIR, 'android', 'version.json'), 'utf8')), st = fs.statSync(APK);
    if (apkSha.m !== st.mtimeMs) apkSha = { m: st.mtimeMs, v: crypto.createHash('sha256').update(fs.readFileSync(APK)).digest('hex') };
    return { code: Number(j.versionCode) || 0, name: String(j.versionName || j.versionCode), size: st.size, sha: apkSha.v };
  } catch { return null; }      // no APK / no version.json uploaded yet: phones are not told about updates
};
let agentSha = { m: 0, ver: 0, sha: '' };
const agentInfo = () => {
  try {
    const f = path.join(AGENT_DIR, 'agent.py'), st = fs.statSync(f);
    if (agentSha.m !== st.mtimeMs) { const t = fs.readFileSync(f); agentSha = { m: st.mtimeMs, ver: Number((/^AGENT_VERSION\s*=\s*(\d+)/m.exec(t.toString('utf8')) || [])[1]) || 0, sha: crypto.createHash('sha256').update(t).digest('hex') }; }
    return { ver: agentSha.ver, sha: agentSha.sha, size: st.size };
  } catch { return null; }
};
app.get('/api/version', (q, s) => s.json({ apk: apkInfo(), agent: agentInfo() }));
app.get('/download', (q, s) => s.type('html').send(downloadPage(baseUrl(q), fs.existsSync(APK))));
function downloadPage(base, hasApk) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Download FreeLock</title>
<style>:root{color-scheme:light dark;--b:#4f46e5}body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:24px 16px;display:grid;place-items:center;min-height:100dvh}
main{max-width:480px;width:100%}h1{margin:0 0 4px}a.btn{display:block;margin:10px 0;padding:14px;border-radius:12px;background:var(--b);color:#fff;text-align:center;text-decoration:none;font-weight:600}
a.alt{background:transparent;color:var(--b);border:1px solid var(--b)}ol{padding-left:20px}small{opacity:.7}code{background:#8882;padding:1px 5px;border-radius:5px}</style></head><body><main>
<h1>FreeLock</h1><p>Install the FreeLock app on this computer. It sets up Python by itself, then asks you to <b>log in</b> with your FreeLock account. After that this device appears in your account by itself.</p>
<a class="btn" id="main" href="/download/freelock-setup.bat">Download for Windows</a>
<a class="btn alt" href="/download/freelock-setup.command">Download for macOS</a>
<a class="btn alt" href="/download/freelock-setup.sh">Download for Linux</a>
<a class="btn alt" id="apk" href="/download/FreeLock.apk">Download for Android (APK)</a>
${hasApk ? '' : '<small id="apkNote">Android: the app file is not uploaded on this server yet (the owner must add FreeLock.apk, see README).</small>'}
<ol><li>Open the downloaded file (Windows: double-click; macOS/Linux: <code>bash freelock-setup.sh</code>; Android: open the APK and allow "install unknown apps").</li><li>Wait 1-3 minutes. The FreeLock window opens.</li><li>Log in with the same email and password (or Google) you use on the FreeLock website. Done: the device now shows in your account.</li></ol>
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
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 * 1024 });
/* a device that went away without saying goodbye (sleep, lost network) must not stay "online": no answer to a ping = connection closed */
setInterval(() => wss.clients.forEach(c => { if (c.alive === false) return c.terminate(); c.alive = false; if (c.readyState === 1) c.ping(); }), 25000).unref();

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
  let role, dev; ws.ip = ip(req); ws.ok = false; ws.rid = null; ws.alive = true; ws.on('pong', () => { ws.alive = true; });
  const timer = setTimeout(() => ws.close(), 8000);
  ws.on('message', async (data, bin) => {
    try {
      if (!dev) {
        if (bin) return;
        const m = JSON.parse(data); if (m.t !== 'auth' || !['agent', 'view'].includes(m.role)) return;
        let d, keyed = !!m.key;
        if (m.role === 'agent') d = await auth(m.id, m.key);
        else if (m.token) {      // logged-in viewer: the account owner, or someone the owner added under Settings > Admins with "Remote access"
          const uid = verify(m.token);
          const sc = uid ? await resolveScope(uid, m.as) : null;
          d = sc && sc.perms.remote ? await Device.findOne({ devId: normId(m.id), owner: sc.ownerId }) : null;
          keyed = true; ws.boss = !!(sc && sc.perms.settings);
        }
        else if (keyed && (badKeys.get(ws.ip) || 0) >= 10) d = null;
        else { d = keyed ? await auth(m.id, m.key) : await find(m.id); if (keyed && !d) badKeys.set(ws.ip, (badKeys.get(ws.ip) || 0) + 1); }      // viewer: key optional
        if (!d) { send(ws, { t: 'error', msg: keyed || m.role === 'agent' ? 'Invalid ID or secret key' : 'Unknown device ID' }); return ws.close(); }
        clearTimeout(timer); dev = d.devId; role = m.role; ws.keyed = keyed; ws.dev = dev;
        if (role === 'agent') {
          const old = agents.get(dev); if (old && old !== ws) old.close();
          agents.set(dev, ws); meta.set(dev, { approve: !!m.approve, v: Number(m.v) || 0 }); d.lastSeen = new Date(); d.lastIp = ws.ip; await d.save();
          send(ws, { t: 'policy', policy: policyOf(d, await ownerOf(d)) });
          tellAgent(dev);
          appsOf(dev).then(c => { if (!c.length) send(ws, { t: 'scan', icons: true }); }).catch(() => {});      // the server has no apps of this device yet: ask for them now
          (viewers.get(dev) || []).forEach(v => { send(v, { t: 'agent', online: true }); ask(dev, v); });
        } else {
          if (!viewers.has(dev)) viewers.set(dev, new Set());
          viewers.get(dev).add(ws); send(ws, { t: 'ready', online: agents.has(dev), access: keyed ? 'key' : 'request' });
          if (agents.has(dev)) ask(dev, ws);
        }
        return;
      }
      if (role === 'agent') {
        if (bin) { granted(dev).forEach(v => { if (v.bufferedAmount < 3e5) send(v, data, true); }); return; }
        const m = JSON.parse(data.toString());
        if (m.t === 'inventory') {
          const old = new Map((invCache.get(dev) || await appsOf(dev)).map(a => [a.k, a.i]));       // keep the icons already received
          const apps = (Array.isArray(m.apps) ? m.apps : []).slice(0, 600).map(x => ({ n: String(x.n || '').slice(0, 80), p: String(x.p || '').slice(0, 260), i: String(x.i || '').slice(0, 12000) })).filter(x => x.n);
          apps.forEach(a => { if (!a.i) a.i = old.get(a.n.toLowerCase()) || ''; });
          const folders = (Array.isArray(m.folders) ? m.folders : []).slice(0, 300).map(x => String(x).slice(0, 200)).filter(Boolean);
          invCache.set(dev, keyed(apps)); invMeta.delete(dev); persistApps(dev);
          await Device.updateOne({ devId: dev }, { $set: { 'inventory.folders': folders } });
        }
        else if (m.t === 'icons') {
          const c = invCache.get(dev) || await appsOf(dev), by = new Map(c.map(a => [a.k, a]));
          (Array.isArray(m.items) ? m.items : []).slice(0, 60).forEach(x => { const a = by.get(String(x.n || '').toLowerCase()); if (a) a.i = String(x.i || '').slice(0, 12000); });
          persistApps(dev);
        }
        else if (m.t === 'inv_err') invMeta.set(dev, { err: String(m.msg || 'Unknown problem').slice(0, 300) });
        else if (m.t === 'fsr') { const p = fsPend.get(m.rid); if (p && p.dev === dev) { clearTimeout(p.t); fsPend.delete(m.rid); p.res.json({ path: m.path || '', items: (m.items || []).slice(0, 500), err: m.err, data: typeof m.data === 'string' ? m.data : undefined, deleted: m.deleted === true, opened: m.opened === true, saved: m.saved === true, done: m.done === true }); } }
        else if (m.t === 'answer') { const v = pend.get(m.rid); if (!v || v.dev !== dev) return; pend.delete(m.rid); v.rid = null; v.ok = !!m.ok; send(v, { t: 'consent', ok: v.ok, why: v.ok ? undefined : 'denied' }); tellAgent(dev); }
        else if (m.t === 'prot') meta.set(dev, { ...(meta.get(dev) || {}), prot: { ver: Number(m.ver) || 0, kind: String(m.kind || '').slice(0, 10), ok: !!m.ok, issues: (Array.isArray(m.issues) ? m.issues : []).slice(0, 6).map(x => String(x).slice(0, 80)), at: Date.now() } });
        else if (m.t === 'cfg') meta.set(dev, { ...(meta.get(dev) || {}), approve: !!m.approve });
        else if (m.t === 'end') { granted(dev).forEach(v => deny(v, 'ended')); tellAgent(dev); }
        else granted(dev).forEach(v => send(v, data.toString()));
      } else if (!bin && ws.ok && (ws.boss || !String(data).includes('uninstall_self'))) {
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
