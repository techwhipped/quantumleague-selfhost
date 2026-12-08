// Settings: node setup.mjs [--name "My League"] [--port 8090] [--bind 127.0.0.1 | 0.0.0.0]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, keepSetupCode, openStore } from './src/store.mjs';
const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] || '' : ''; };
const dataDir = process.env.QL_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
// a new install has no shared server machine key at all: every machine gets its own credential (this PC's by enroll.mjs, others by a code)
const fresh = !fs.existsSync(path.join(dataDir, 'config.json'));
const s = openStore(dataDir);
if (fresh) { s.config.legacyAgentKey = false; delete s.config.agentKey; }
if (arg('name')) s.config.name = arg('name').slice(0, 40);
if (arg('port')) s.config.port = Number(arg('port'));
if (arg('bind')) s.config.bind = arg('bind');
// QL_ADMIN_USER + QL_ADMIN_PASSWORD: your admin account (made, or its password replaced). Without them, the admin page asks for one the first
// time it is opened (from another PC: with the setup code the installer shows).
const user = process.env.QL_ADMIN_USER || '', password = process.env.QL_ADMIN_PASSWORD || '';
if (!Array.isArray(s.config.admins)) { s.config.admins = s.config.adminHash ? [{ username: 'admin', passwordHash: s.config.adminHash }] : []; delete s.config.adminHash; }
if (user && password) {
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(user) || password.length < 10) { console.error('Admin usernames are 3 to 32 letters, numbers, . - or _; passwords at least 10 characters.'); process.exit(1); }
  const a = s.config.admins.find((x) => x.username.toLowerCase() === user.toLowerCase());
  if (a) a.passwordHash = hashPassword(password); else s.config.admins.push({ username: user, passwordHash: hashPassword(password) });
  console.log(`Admin account: ${user}`);
}
keepSetupCode(s.config);
s.saveConfig();
