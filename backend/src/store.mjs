// What the backend keeps on disk: data/config.json, players.json, sessions.json, admin-sessions.json, history.json. Written to a temporary file first, so a
// power cut never leaves half a file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const START_LEVEL = 25; // the game locks ranked below a player level: everyone starts above it
const SESSION_DAYS = 7;

export function openStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const read = (name, empty) => { const f = path.join(dir, name); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : empty; };
  const write = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f + '.tmp', JSON.stringify(data, null, 1), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };
  const pending = new Map();
  const later = (name, get) => { if (!pending.has(name)) pending.set(name, setTimeout(() => { pending.delete(name); write(name, get()); }, 200)); };

  const s = {
    dir,
    config: { name: 'Quantum League', registration: true, news: '', ...read('config.json', {}) },
    players: read('players.json', {}),
    sessions: read('sessions.json', {}), // hashed token -> { userId, kind: 'launcher' | 'game', at }
    adminSessions: read('admin-sessions.json', {}), // hashed token -> { until, user }
    history: read('history.json', []),
    saveConfig: () => write('config.json', s.config),
    savePlayers: () => later('players.json', () => s.players),
    saveSessions: () => later('sessions.json', () => s.sessions),
    saveAdminSessions: () => later('admin-sessions.json', () => s.adminSessions),
    saveHistory: () => later('history.json', () => s.history),
    flush: () => { for (const t of pending.values()) clearTimeout(t); pending.clear(); write('players.json', s.players); write('sessions.json', s.sessions); write('admin-sessions.json', s.adminSessions); write('history.json', s.history); },
    log: (line) => {
      const text = `[${new Date().toISOString()}] ${line}`;
      if (!process.env.QL_QUIET) console.log(text);
      const f = path.join(dir, 'backend.log');
      try { if (fs.existsSync(f) && fs.statSync(f).size > 5e6) fs.renameSync(f, f + '.old'); fs.appendFileSync(f, text + '\n'); } catch { /* never stops the backend */ }
    },
    byName: (name) => Object.values(s.players).find((p) => p.userName.toLowerCase() === String(name).toLowerCase()),
    newSession(userId, kind) {
      // one game per account: a new game session ends the old one
      if (kind === 'game') for (const [t, x] of Object.entries(s.sessions)) if (x.kind === 'game' && x.userId === userId) delete s.sessions[t];
      const token = crypto.randomBytes(24).toString('base64url');
      s.sessions[hashToken(token)] = { userId, kind, at: Date.now() };
      s.saveSessions();
      return token;
    },
    session(token, kind) {
      const x = s.sessions[hashToken(String(token || ''))];
      if (!x || x.kind !== kind || (kind === 'game' && Date.now() - x.at > SESSION_DAYS * 86400000)) return null;
      const p = s.players[x.userId];
      // a banned player's launcher stays signed in (it shows the ban); their game does not
      return p && !(p.banned && kind === 'game') ? p : null;
    },
    dropSessions(userId, kind = '') { for (const [t, x] of Object.entries(s.sessions)) if (x.userId === userId && (!kind || x.kind === kind)) delete s.sessions[t]; s.saveSessions(); },
  };
  for (const [t, x] of Object.entries(s.sessions)) if (x.kind === 'game' && Date.now() - x.at > SESSION_DAYS * 86400000) delete s.sessions[t];
  for (const [t, x] of Object.entries(s.adminSessions)) if (!(x.until > Date.now())) delete s.adminSessions[t];
  // players have no passwords (they did in the first version): nothing of them is kept
  for (const p of Object.values(s.players)) if ('passwordHash' in p) { delete p.passwordHash; s.savePlayers(); }
  if (!s.config.agentKey) { s.config.agentKey = crypto.randomBytes(24).toString('base64url'); s.saveConfig(); }
  return s;
}

// Tokens are kept hashed: someone who reads sessions.json cannot sign in with it.
export const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(password, salt, 32).toString('hex');
}
export async function checkPassword(password, stored) {
  const [salt, want] = String(stored || '').split(':');
  if (!salt || !want) return false;
  return new Promise((done) => crypto.scrypt(String(password), Buffer.from(salt, 'hex'), 32, (e, got) => done(!e && crypto.timingSafeEqual(got, Buffer.from(want, 'hex')))));
}
/** While there is no admin account, its first one needs this code (the installer shows it), unless the page is opened on the backend's own PC. */
export function keepSetupCode(config) {
  if (Array.isArray(config.admins) && config.admins.length) delete config.setupCode;
  else if (!config.setupCode) config.setupCode = [0, 1, 2].map(() => Array.from({ length: 4 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[crypto.randomInt(31)]).join('')).join('-');
}
export const sameText = (a, b) => hashToken(String(a)) === hashToken(String(b));

export function newPlayer(userName) {
  return {
    userId: crypto.randomUUID(), userName, created: Date.now(), lastSeen: 0,
    xp: 0, level: START_LEVEL, coins: 100000, battlePoints: 0, banned: false, registry: {},
    stats: {
      casualSingleWins: 0, casualSingleLosses: 0, casualDoublesWins: 0, casualDoublesLosses: 0,
      rankedSingleWins: 0, rankedSingleLosses: 0, rankedDoublesWins: 0, rankedDoublesLosses: 0, rankedElo: 1000, casualElo: 1000,
    },
  };
}

/** At most `max` tries per `ms` for each key (an address). */
export function limiter(max, ms) {
  const seen = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of seen) if (v.until < now) seen.delete(k); }, 60000).unref();
  return (key) => {
    const now = Date.now();
    let v = seen.get(key);
    if (!v || v.until < now) seen.set(key, v = { n: 0, until: now + ms });
    return ++v.n <= max;
  };
}
