const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || ROOT;
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

let db = { users: [], convs: [], messages: [], tokens: {} };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
db.users = db.users || []; db.convs = db.convs || []; db.messages = db.messages || []; db.tokens = db.tokens || {};

function save() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DATA_FILE);
}
const uid = () => crypto.randomBytes(9).toString('hex');
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');

function publicUser(u) { return { id: u.id, username: u.username, name: u.name }; }
function userById(id) { return db.users.find(u => u.id === id); }
function convById(id) { return db.convs.find(c => c.id === id); }
function convView(c, meId) {
  const names = c.members.map(m => { const u = userById(m); return u ? (u.name || u.username) : '؟'; });
  const last = db.messages.filter(m => m.convId === c.id).slice(-1)[0] || null;
  let title = c.name;
  if (c.type === 'dm') {
    const other = c.members.find(m => m !== meId);
    const u = userById(other);
    title = u ? (u.name || u.username) : 'محادثة';
  }
  return { id: c.id, type: c.type, title, members: c.members, memberNames: names, last: last ? { text: last.imageUrl ? 'صورة' : last.text, ts: last.ts } : null };
}

// ---- websockets ----
const sockets = new Map(); // userId -> Set(ws)
const wss = new WebSocketServer({ noServer: true });

function sendTo(userIds, payload) {
  const data = JSON.stringify(payload);
  for (const id of userIds) {
    const set = sockets.get(id);
    if (!set) continue;
    for (const ws of set) { try { ws.send(data); } catch (e) {} }
  }
}

// ---- http helpers ----
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 12 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); } chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function authUser(req, urlObj) {
  let token = req.headers['x-token'];
  if (!token && urlObj) token = urlObj.searchParams.get('token');
  if (!token) return null;
  const userId = db.tokens[token];
  if (!userId) return null;
  return userById(userId) || null;
}

const MIME_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };

function saveImage(dataUrl) {
  const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) return null;
  const mime = m[1];
  const ext = MIME_EXT[mime];
  if (!ext) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 8 * 1024 * 1024) return null;
  const name = uid() + ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
  return '/uploads/' + name;
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, 'http://localhost');
  const p = urlObj.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' });
    return res.end();
  }

  try {
    if (p === '/health') return json(res, 200, { ok: true, users: db.users.length, messages: db.messages.length });

    if (p === '/api/signup' && req.method === 'POST') {
      const b = await readBody(req);
      const username = (b.username || '').trim().toLowerCase();
      const password = b.password || '';
      if (!/^[a-z0-9_.]{3,20}$/.test(username)) return json(res, 400, { error: 'اسم المستخدم لازم 3-20 حرف إنجليزي/أرقام' });
      if (password.length < 4) return json(res, 400, { error: 'كلمة السر لازم 4 حروف على الأقل' });
      if (db.users.some(u => u.username === username)) return json(res, 400, { error: 'اسم المستخدم موجود بالفعل' });
      const salt = crypto.randomBytes(8).toString('hex');
      const user = { id: uid(), username, name: (b.name || '').trim() || username, salt, pass: hash(password, salt), createdAt: Date.now() };
      db.users.push(user);
      const token = uid() + uid();
      db.tokens[token] = user.id;
      save();
      return json(res, 200, { token, user: publicUser(user) });
    }

    if (p === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      const username = (b.username || '').trim().toLowerCase();
      const user = db.users.find(u => u.username === username);
      if (!user || hash(b.password || '', user.salt) !== user.pass) return json(res, 400, { error: 'بيانات الدخول غلط' });
      const token = uid() + uid();
      db.tokens[token] = user.id;
      save();
      return json(res, 200, { token, user: publicUser(user) });
    }

    if (p === '/api/me') {
      const u = authUser(req, urlObj);
      if (!u) return json(res, 401, { error: 'unauthorized' });
      return json(res, 200, { user: publicUser(u) });
    }

    if (p === '/api/users') {
      const u = authUser(req, urlObj);
      if (!u) return json(res, 401, { error: 'unauthorized' });
      return json(res, 200, { users: db.users.filter(x => x.id !== u.id).map(publicUser) });
    }

    if (p === '/api/convs') {
      const u = authUser(req, urlObj);
      if (!u) return json(res, 401, { error: 'unauthorized' });
      const mine = db.convs.filter(c => c.members.includes(u.id)).map(c => convView(c, u.id));
      mine.sort((a, b) => ((b.last ? b.last.ts : 0) - (a.last ? a.last.ts : 0)));
      return json(res, 200, { convs: mine });
    }

    if (p === '/api/dm' && req.method === 'POST') {
      const u = authUser(req, urlObj);
      if (!u) return json(res, 401, { error: 'unauthorized' });
      const b = await readBody(req);
      const other = userById(b.userId);
      if (!other) return json(res, 400, { error: 'المستخدم غير موجود' });
      let conv = db.convs.find(c => c.type === 'dm' && c.members.length === 2 && c.members.includes(u.id) && c.members.includes(other.id));
      if (!conv) {
        conv = { id: uid(), type: 'dm', name: null, members: [u.id, other.id], createdAt: Date.now() };
        db.convs.push(conv); save();
        sendTo(conv.members, { type: 'conv-updated' });
      }
      return json(res, 200, { conv: convView(conv, u.id) });
    }

    if (p === '/api/groups' && req.method === 'POST') {
      const u = authUser(req, urlObj);
      if (!u) return json(res, 401, { error: 'unauthorized' });
      const b = await readBody(req);
      const name = (b.name || '').trim();
      if (!name) return json(res, 400, { error: 'اسم المجموعة مطلوب' });
      const memberIds = Array.isArray(b.memberIds) ? b.memberIds.filter(id => userById(id)) : [];
      const conv = { id: uid(), type: 'group', name, members: [u.id, ...memberIds.filter(id => id !== u.id)], createdAt: Date.now() };
      db.convs.push(conv); save();
      sendTo(conv.members, { type: 'conv-updated' });
      return json(res, 200, { conv: convView(conv, u.id) });
    }

    if (p === '/api/messages' && req.method === 'GET') {
      const u = authUser(req, urlObj);
      if (!u) return json(res, 401, { error: 'unauthorized' });
      const conv = convById(urlObj.searchParams.get('convId'));
      if (!conv || !conv.members.includes(u.id)) return json(res, 404, { error: 'not found' });
      const msgs = db.messages.filter(m => m.convId === conv.id).map(m => ({ ...m, fromName: (userById(m.from) || {}).name || '؟' }));
      return json(res, 200, { messages: msgs });
    }

    if (p === '/api/messages' && req.method === 'POST') {
      const u = authUser(req, urlObj);
      if (!u) return json(res, 401, { error: 'unauthorized' });
      const b = await readBody(req);
      const conv = convById(b.convId);
      if (!conv || !conv.members.includes(u.id)) return json(res, 404, { error: 'not found' });
      let imageUrl = null;
      if (b.image) {
        imageUrl = saveImage(b.image);
        if (!imageUrl) return json(res, 400, { error: 'الصورة مش مقبولة' });
      }
      const text = (b.text || '').trim();
      if (!text && !imageUrl) return json(res, 400, { error: 'الرسالة فاضية' });
      const msg = { id: uid(), convId: conv.id, from: u.id, fromName: u.name, text, imageUrl, ts: Date.now() };
      db.messages.push(msg); save();
      sendTo(conv.members, { type: 'message', message: msg, convId: conv.id });
      return json(res, 200, { message: msg });
    }

    if (p.startsWith('/uploads/')) {
      const file = path.join(UPLOAD_DIR, path.basename(p));
      if (fs.existsSync(file)) {
        const ext = path.extname(file);
        const type = Object.keys(MIME_EXT).find(k => MIME_EXT[k] === ext) || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=86400' });
        return fs.createReadStream(file).pipe(res);
      }
      res.writeHead(404); return res.end('not found');
    }

    if (p === '/app.apk') {
      const apk = path.join(ROOT, 'dist', 'chat-demo.apk');
      if (fs.existsSync(apk)) {
        const st = fs.statSync(apk);
        res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': st.size, 'Content-Disposition': 'attachment; filename="chat-demo.apk"', 'Access-Control-Allow-Origin': '*' });
        return fs.createReadStream(apk).pipe(res);
      }
      res.writeHead(404); return res.end('apk not built yet');
    }

    if (p === '/' || p === '/index.html') {
      const html = path.join(ROOT, 'assets', 'index.html');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return fs.createReadStream(html).pipe(res);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  } catch (e) {
    json(res, 500, { error: 'server error: ' + e.message });
  }
});

server.on('upgrade', (req, socket, head) => {
  const urlObj = new URL(req.url, 'http://localhost');
  if (urlObj.pathname !== '/ws') { socket.destroy(); return; }
  const userId = db.tokens[urlObj.searchParams.get('token') || ''];
  if (!userId) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => {
    ws.userId = userId;
    if (!sockets.has(userId)) sockets.set(userId, new Set());
    sockets.get(userId).add(ws);
    ws.on('close', () => { const s = sockets.get(userId); if (s) { s.delete(ws); if (!s.size) sockets.delete(userId); } });
    ws.on('error', () => {});
    try { ws.send(JSON.stringify({ type: 'hello', userId })); } catch (e) {}
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log('chat server on ' + PORT));
