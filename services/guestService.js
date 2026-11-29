const crypto = require('node:crypto');
const { db } = require('./db');

// The cookie is a bearer secret. Its digest and the unrelated room identity
// are deliberately separate, so neither room records nor profiles grant access.
const COOKIE = 'listen_guest';
const MAX_AGE = 365 * 24 * 60 * 60 * 1000;
db.exec(`CREATE TABLE IF NOT EXISTS guest_sessions (
  token_hash TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL DEFAULT '', expires_at INTEGER NOT NULL
); CREATE INDEX IF NOT EXISTS guest_expiry ON guest_sessions(expires_at)`);
const lookup = db.prepare('SELECT id, username, expires_at AS expiresAt FROM guest_sessions WHERE token_hash = ? AND expires_at > ?');
const insert = db.prepare('INSERT INTO guest_sessions(token_hash, id, expires_at) VALUES (?, ?, ?)');
const update = db.prepare('UPDATE guest_sessions SET username = ? WHERE id = ?');
const prune = db.prepare('DELETE FROM guest_sessions WHERE expires_at <= ?');
let nextCleanup = 0;
const digest = token => crypto.createHash('sha256').update(token).digest('hex');

function fromCookie(header = '') {
  const token = /(?:^|;\s*)listen_guest=([A-Za-z0-9_-]{43})(?:;|$)/.exec(header)?.[1];
  return token ? lookup.get(digest(token), Date.now()) : null;
}

function bootstrap(req, res) {
  res.set('Cache-Control', 'no-store');
  const current = fromCookie(req.headers.cookie);
  if (current) return res.json({ username: current.username });
  const now = Date.now();
  if (now >= nextCleanup) {
    prune.run(now);
    nextCleanup = now + 3600000;
  }
  const token = crypto.randomBytes(32).toString('base64url');
  insert.run(digest(token), `guest_${crypto.randomUUID()}`, now + MAX_AGE);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: MAX_AGE,
    secure: req.secure || process.env.NODE_ENV === 'production' });
  res.json({ username: '' });
}

function setName(req, res, notify) {
  res.set('Cache-Control', 'no-store');
  const guest = fromCookie(req.headers.cookie);
  if (!guest) return res.status(401).json({ message: '匿名会话已失效，请刷新页面' });
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  if (!username || [...username].length > 12 || /[\u0000-\u001f\u007f]/u.test(username)) {
    return res.status(400).json({ message: '昵称须为 1–12 个字符，不能包含控制字符' });
  }
  update.run(username, guest.id);
  notify(guest.id, username);
  res.json({ username });
}

function generateRandomHandle() {
  const code = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `听友_${code}`;
}

function assignRandomHandle(guestId) {
  const handle = generateRandomHandle();
  update.run(handle, guestId);
  return handle;
}

module.exports = { fromCookie, bootstrap, setName, generateRandomHandle, assignRandomHandle };
