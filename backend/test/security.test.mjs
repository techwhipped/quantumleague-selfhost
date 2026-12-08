// node --test backend/test     Security: who may do what, over what. Synthetic data only: no game, no real keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
process.env.QL_QUIET = '1';
const { createServer } = await import('../server.mjs');
const { hashPassword, limiter } = await import('../src/store.mjs');
const sec = await import('../src/security.mjs');
const { cleanAddress } = await import('../src/matches.mjs');

const item = (sku, styles) => ({ item: { sku: `timewatch.items.${sku}` }, styles: styles.map((s) => ({ sku: `timewatch.items.${s}` })) });
const CATALOG = JSON.stringify({ characters: [item('char.bjarne', ['style.bjarne.default.style1'])], weapons: [], playertitles: [], rewards: [] });

async function backend(t, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-sec-'));
  fs.writeFileSync(path.join(dir, 'catalog.json'), CATALOG);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ admins: [{ username: 'boss', passwordHash: hashPassword('admin-pass-1') }], agentKey: 'shared-key', signupsPerHour: 100, ...config }));
  const b = createServer({ dir });
  await new Promise((d) => b.server.listen(0, '127.0.0.1', d));
  const base = `http://127.0.0.1:${b.server.address().port}`;
  t.after(() => { b.server.closeAllConnections(); b.server.close(); });
  const post = async (p, body = {}, token = '', headers = {}) => {
    const r = await fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } });
    return { status: r.status, headers: r.headers, ...(await r.json().catch(() => ({}))) };
  };
  const adminToken = async () => (await post('/api/admin/login', { username: 'boss', password: 'admin-pass-1' })).token;
  return { ...b, dir, base, post, adminToken };
}

// ---------- addresses and proxies
test('address ranges', () => {
  assert.ok(sec.inRange('10.1.2.3', '10.0.0.0/8')); assert.ok(!sec.inRange('11.1.2.3', '10.0.0.0/8'));
  assert.ok(sec.inRange('::ffff:192.168.1.4', '192.168.0.0/16'));
  assert.ok(sec.inRange('fd12::1', 'fc00::/7')); assert.ok(!sec.inRange('2001:db8::1', 'fc00::/7'));
  assert.ok(sec.isPrivate('100.101.1.1'), 'Tailscale'); assert.ok(!sec.isPrivate('26.1.2.3'), 'Radmin VPN addresses are public ones: list them in httpNetworks');
  assert.ok(!sec.isPrivate('203.0.113.5')); assert.ok(sec.isLoopback('::1'));
});

test('forwarded headers count only from a trusted proxy, and cannot be chosen by the client', () => {
  const req = (peer, headers = {}) => ({ socket: { remoteAddress: peer }, headers });
  assert.deepEqual(sec.clientOf(req('203.0.113.5', { 'x-forwarded-for': '127.0.0.1', 'x-forwarded-proto': 'https' }), {}), { remote: '203.0.113.5', peer: '203.0.113.5', secure: false, viaProxy: false }, 'no proxy trusted: headers ignored');
  const c = { trustedProxies: ['127.0.0.1'] };
  const r = sec.clientOf(req('127.0.0.1', { 'x-forwarded-for': '10.9.9.9, 198.51.100.7', 'x-forwarded-proto': 'https' }), c);
  assert.equal(r.remote, '198.51.100.7', 'the right-most address the proxy saw, not one the client wrote in front'); assert.equal(r.secure, true);
  assert.equal(sec.clientOf(req('198.51.100.8', { 'x-forwarded-for': '127.0.0.1' }), c).remote, '198.51.100.8', 'an untrusted peer cannot claim to be this PC');
  assert.deepEqual(sec.trustedProxies({ trustProxy: true }), ['127.0.0.1', '::1'], 'the old switch still means a proxy on this PC');
});

test('plain HTTP policy', () => {
  assert.ok(sec.plainHttpAllowed({}, '203.0.113.5'), 'older installs: allowed (with a warning at start)');
  assert.ok(!sec.plainHttpAllowed({ remoteHttp: 'deny' }, '203.0.113.5'));
  assert.ok(sec.plainHttpAllowed({ remoteHttp: 'deny' }, '127.0.0.1'), 'this PC always');
  assert.ok(sec.plainHttpAllowed({ remoteHttp: 'private' }, '192.168.1.20'));
  assert.ok(!sec.plainHttpAllowed({ remoteHttp: 'private' }, '26.10.1.1'));
  assert.ok(sec.plainHttpAllowed({ remoteHttp: 'private', httpNetworks: ['26.0.0.0/8'] }, '26.10.1.1'));
});

test('limits remember a bounded number of keys', () => {
  const l = limiter(1, 60000, 3);
  assert.ok(l('a')); assert.ok(!l('a'));
  for (const k of ['b', 'c', 'd']) l(k);
  assert.ok(l('a'), 'the oldest was forgotten (memory stays bounded)');
});

test('agent-reported addresses are checked', () => {
  for (const ok of ['203.0.113.5', 'play.example.com', '::1']) assert.equal(cleanAddress(ok), ok);
  for (const bad of ['a b', 'x"y', '<script>', 'http://x', 'a'.repeat(200)]) assert.equal(cleanAddress(bad), '');
});

// ---------- transport policy end to end (a proxy on this PC says the client is on the internet)
test('remote plain HTTP is refused when the host says so; https through the proxy works', async (t) => {
  const b = await backend(t, { remoteHttp: 'deny', trustedProxies: ['127.0.0.1'] });
  const far = { 'X-Forwarded-For': '203.0.113.5', 'X-Forwarded-Proto': 'http' }, farTls = { ...far, 'X-Forwarded-Proto': 'https' };
  assert.equal((await b.post('/api/register', { name: 'Anna' }, '', far)).status, 403);
  assert.equal((await b.post('/api/admin/login', { username: 'boss', password: 'admin-pass-1' }, '', far)).status, 403, 'not even a password goes over it');
  const ok = await b.post('/api/register', { name: 'Anna' }, '', farTls);
  assert.ok(ok.token); assert.equal(ok.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal((await fetch(b.base + '/ql.json', { headers: far })).status, 200, 'finding the community is public');
  assert.ok((await b.post('/api/register', { name: 'Carl' })).token, 'this PC itself: plain HTTP is fine');
});

test('a real https backend: works, and a certificate nobody vouches for is refused', async (t) => {
  let openssl = 'openssl';
  try { execFileSync(openssl, ['version'], { stdio: 'ignore' }); } catch { t.skip('no openssl here to make a test certificate'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-tls-')), key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const b = await backend(t, { tls: { cert, key }, remoteHttp: 'deny' });
  const port = b.server.address().port;
  await assert.rejects(fetch(`https://127.0.0.1:${port}/ql.json`), 'a self-made certificate is not trusted: refused, no fallback');
  const body = await new Promise((done, fail) => https.get({ host: '127.0.0.1', port, path: '/ql.json', ca: fs.readFileSync(cert) }, (r) => { let s = ''; r.on('data', (c) => (s += c)); r.on('end', () => done(s)); }).on('error', fail));
  assert.equal(JSON.parse(body).app, 'quantumleague-selfhost', 'trusted the certificate: it works');
  await assert.rejects(fetch(`http://127.0.0.1:${port}/ql.json`), 'no plain HTTP on the https port');
});

// ---------- server machines
const poll = (b, body) => b.post('/api/agent', { capacity: 2, matches: [], name: 'M', ...body });

test('server machines: a one-time code enrolls one; its credential works for it alone', async (t) => {
  const b = await backend(t), admin = await b.adminToken();
  const { code } = await b.post('/api/admin/machine-code', {}, admin);
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const e = await b.post('/api/agent-enroll', { id: 'box-a', name: 'A', code });
  assert.ok(e.token);
  assert.equal((await b.post('/api/agent-enroll', { id: 'box-b', name: 'B', code })).status, 401, 'a code works once');
  assert.equal((await poll(b, { id: 'box-a', token: e.token })).success, true);
  assert.equal((await poll(b, { id: 'box-b', token: e.token })).status, 401, 'not for another machine');
  assert.equal((await poll(b, { id: 'box-a', token: 'x' + e.token })).status, 401);
  const saved = fs.readFileSync(path.join(b.dir, 'machines.json'), 'utf8');
  assert.ok(!saved.includes(e.token), 'only its hash is kept');
  // removed: at once, and its matches close
  await b.post('/api/admin/machine-remove', { id: 'box-a' }, admin);
  assert.equal((await poll(b, { id: 'box-a', token: e.token })).status, 401);
  assert.equal((await b.post('/api/admin/overview', {}, admin)).machines.length, 0);
});

test('server machines: the old shared key keeps older machines running and moves them over', async (t) => {
  const b = await backend(t), admin = await b.adminToken();
  const first = await poll(b, { id: 'old-box', key: 'shared-key' });
  assert.equal(first.success, true); assert.ok(first.token, 'its own credential comes with the answer');
  assert.equal((await poll(b, { id: 'old-box', key: 'shared-key' })).success, true, 'a machine not updated yet keeps working');
  assert.equal((await poll(b, { id: 'old-box', token: first.token })).success, true);
  assert.equal((await poll(b, { id: 'old-box', key: 'shared-key' })).status, 401, 'once it used its own credential, the shared key no longer speaks for it');
  assert.equal((await poll(b, { id: 'new-box', key: 'wrong' })).status, 401);
  // switched off: the key enrolls nothing and runs nothing
  await b.post('/api/admin/legacy-key', { on: false }, admin);
  assert.equal((await poll(b, { id: 'other-box', key: 'shared-key' })).status, 401);
  assert.equal((await b.post('/api/agent-enroll', { id: 'other-box', key: 'shared-key' })).status, 401);
  assert.equal((await b.post('/api/admin/agent-key', {}, admin)).status, 400, 'and is not shown any more');
  assert.equal((await poll(b, { id: 'old-box', token: first.token })).success, true, 'machines with their own credential carry on');
});

test('server machines: a machine is believed only about its own matches, and only sensible values', async (t) => {
  const b = await backend(t), admin = await b.adminToken();
  const enroll = async (id) => (await b.post('/api/agent-enroll', { id, code: (await b.post('/api/admin/machine-code', {}, admin)).code })).token;
  const [ta, tb] = [await enroll('box-a'), await enroll('box-b')];
  await poll(b, { id: 'box-a', token: ta, capacity: 2 }); await poll(b, { id: 'box-b', token: tb, capacity: 0 });
  const p = async (n) => { const { token } = await b.post('/api/register', { name: n }), { session } = await b.post('/api/session', {}, token); const g = (r, body) => b.post(`/p/${session}/${r}`, body); await g('login-userpass', { userName: n }); return g; };
  const [a, c] = [await p('Anna'), await p('Carl')];
  await a('matchmaking-start', { ruleName: 'Single' }); await c('matchmaking-start', { ruleName: 'Single' });
  const [m] = (await poll(b, { id: 'box-a', token: ta })).start;
  assert.ok(m, 'the match went to box-a');
  await poll(b, { id: 'box-b', token: tb, matches: [{ id: m.id, state: 'closed', port: 1 }] });
  assert.equal(b.matches.matches.get(m.id).state, 'starting', 'box-b cannot close box-a\'s match');
  await poll(b, { id: 'box-a', token: ta, address: 'x" onmouseover="y', matches: [{ id: m.id, state: 'nonsense', port: 80 }] });
  assert.equal(b.matches.matches.get(m.id).state, 'starting'); assert.equal(b.matches.matches.get(m.id).port, 0, 'a port below 1024 is not taken');
  assert.equal(b.matches.boxes.get('box-a').address, '', 'an address that is no address is dropped');
  assert.equal((await poll(b, { id: '../x', token: ta })).status, 401);
});

test('the installer enrolls the machine on this PC directly', async (t) => {
  const b = await backend(t, { legacyAgentKey: false });
  const agentFile = path.join(b.dir, 'agent.json');
  fs.writeFileSync(agentFile, JSON.stringify({ id: 'this-pc', name: 'Here', key: 'old' }));
  execFileSync(process.execPath, [path.join(import.meta.dirname, '..', 'enroll.mjs')], { env: { ...process.env, QL_DATA: b.dir, QL_AGENT_FILE: agentFile }, stdio: 'ignore' });
  const a = JSON.parse(fs.readFileSync(agentFile, 'utf8'));
  assert.equal(a.key, ''); assert.ok(a.token);
  assert.equal((await poll(b, { id: 'this-pc', token: a.token })).success, true, 'the running backend picks it up');
});

// ---------- sign-ins
test('players: signing out ends the sign-in on the backend; a code works once', async (t) => {
  const b = await backend(t);
  const { token } = await b.post('/api/register', { name: 'Anna' });
  const { code } = await b.post('/api/sign-out', {}, token);
  assert.equal((await b.post('/api/me', {}, token)).status, 401, 'the old sign-in is gone');
  const back = await b.post('/api/login', { code });
  assert.ok(back.token);
  assert.equal((await b.post('/api/login', { code })).status, 401, 'once only');
});

test('players: a launcher sign-in unused for too long ends', async (t) => {
  const b = await backend(t, { launcherIdleDays: 30 });
  const { token } = await b.post('/api/register', { name: 'Anna' });
  assert.equal((await b.post('/api/me', {}, token)).name, 'Anna');
  for (const x of Object.values(b.store.sessions)) x.seen = x.at = Date.now() - 31 * 86400000;
  assert.equal((await b.post('/api/me', {}, token)).status, 401);
});

test('admins: signing out ends the sign-in; the admin page can be limited to some networks', async (t) => {
  const b = await backend(t, { trustedProxies: ['127.0.0.1'], adminNetworks: ['10.0.0.0/8'] });
  const token = await b.adminToken();
  await b.post('/api/admin/logout', {}, token);
  assert.equal((await b.post('/api/admin/overview', {}, token)).status, 401);
  const far = { 'X-Forwarded-For': '203.0.113.5' }, vpn = { 'X-Forwarded-For': '10.1.1.1' };
  assert.equal((await fetch(b.base + '/admin', { headers: far })).status, 404);
  assert.equal((await b.post('/api/admin/login', { username: 'boss', password: 'admin-pass-1' }, '', far)).status, 404);
  assert.equal((await fetch(b.base + '/admin', { headers: vpn })).status, 200);
  assert.equal((await fetch(b.base + '/ql.json', { headers: far })).status, 200, 'players are not affected');
});

test('admins: guessing one admin\'s password from many addresses still runs out', async (t) => {
  const b = await backend(t, { trustedProxies: ['127.0.0.1'] });
  let last;
  for (let i = 0; i < 12; i++) last = await b.post('/api/admin/login', { username: 'boss', password: 'wrong-' + i }, '', { 'X-Forwarded-For': `203.0.113.${i + 1}` });
  assert.equal(last.status, 429);
});

test('the admin page: a Content-Security-Policy that lets only its own script run', async (t) => {
  const b = await backend(t);
  const r = await fetch(b.base + '/admin'), csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/); assert.match(csp, /default-src 'none'/); assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
});
