// node --test backend/test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gameXp } from '../src/matches.mjs';
process.env.QL_QUIET = '1';
const { createServer } = await import('../server.mjs');
const { hashPassword } = await import('../src/store.mjs');
// a made-up item list (the real one comes from the host's own game copy)
const item = (sku, styles) => ({ item: { sku: `timewatch.items.${sku}` }, styles: styles.map((s) => ({ sku: `timewatch.items.${s}` })) });
const CATALOG = JSON.stringify({ characters: ['bjarne', 'levka'].map((n) => item(`char.${n}`, [1, 2, 3].map((i) => `style.${n}.default.style${i}`))), weapons: [item('weapon.smg', ['wpnstyle.smg.default.style1'])],
  playertitles: [item('playertitle.one', [])], rewards: ['timewatch.items.style.levka.default.style2'] });
const dataDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-test-')); fs.writeFileSync(path.join(d, 'catalog.json'), CATALOG); return d; };

async function backend(t, capacity = 4) {
  const dir = dataDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ admins: [{ username: 'boss', passwordHash: hashPassword('admin-pass-1') }], agentKey: 'k', signupsPerHour: 100 }));
  const b = createServer({ dir });
  await new Promise((d) => b.server.listen(0, '127.0.0.1', d));
  const base = `http://127.0.0.1:${b.server.address().port}`;
  t.after(() => { b.server.closeAllConnections(); b.server.close(); });
  const post = async (p, body = {}, token = '') => { const r = await fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: token ? { Authorization: `Bearer ${token}` } : {} }); return { status: r.status, ...(await r.json()) }; };
  const box = (matches = []) => post('/api/agent', { key: 'k', id: 'box', name: 'Box', capacity, matches });
  const player = async (name) => {
    const { token } = await post('/api/register', { name }), { session } = await post('/api/session', {}, token);
    const g = (route, body) => post(`/p/${session}/${route}`, body);
    const login = await g('login-userpass', { userName: name });
    return { name, token, session, g, id: login.userId, play: async (ruleName) => (await g('matchmaking-start', { ruleName })).TicketId, poll: (ticketid) => g('matchmaking-poll', { ticketid }) };
  };
  const admin = async (what, body) => post('/api/admin/' + what, body, (await post('/api/admin/login', { username: 'boss', password: 'admin-pass-1' })).token);
  await box();
  return { ...b, base, post, box, player, admin };
}
const join = (b, p, code) => b.matches.joinRoom(b.store.players[p.id], code);
const result = (b, m, win, lose) => b.post(`/m/${m.id}.${m.secret}/server-matchresult`, { matchresult: { winnerTeam: win.map((p) => ({ userId: p.id, bonusXP: 50 })), loserTeam: lose.map((p) => ({ userId: p.id })), endGameReason: 'MatchComplete' } });

test('ranked solos from search to rating', async (t) => {
  const b = await backend(t), [a, c] = [await b.player('Anna'), await b.player('Carl')];
  const ta = await a.play('RankedSingles');
  assert.equal((await a.poll(ta)).Status, 'SEARCHING');
  const casual = await c.play('Single');
  assert.equal((await a.poll(ta)).Status, 'SEARCHING', 'ranked and casual do not mix');
  await c.g('matchmaking-stop', { ticketid: casual });
  const tc = await c.play('RankedSingles');
  assert.equal((await a.poll(ta)).Status, 'PLACING');
  const [m] = (await b.box()).start;
  assert.equal(m.size, 1); assert.deepEqual(m.roster.map((p) => p.team).sort(), [0, 1]);
  await b.box([{ id: m.id, state: 'ready', port: 17800 }]);
  const go = await c.poll(tc);
  assert.equal(go.Status, 'COMPLETED'); assert.equal(go.IpAddress, '127.0.0.1'); assert.equal(go.Port, 17800); assert.equal(go.PlayerSessionId, `${c.id}?Name=Carl`);
  const r = await result(b, m, [c], [a]);
  assert.deepEqual(r[c.id].new.scoreEntry, { score: 32, level: 3 }); assert.deepEqual(r[a.id].new.scoreEntry, { score: 68, level: 2 });   // 1016 and 984
  assert.equal(r[c.id].new.xp, gameXp(150)); assert.equal(r[c.id].old.xp, gameXp(0));
  assert.deepEqual(await result(b, m, [a], [c]), r, 'a second result changes nothing');
  assert.equal((await b.post('/api/me', {}, c.token)).stats.rankedSingleWins, 1);
});

test('searching twice for the same mode keeps the match', async (t) => {
  const b = await backend(t), [a, c] = [await b.player('Anna'), await b.player('Carl')];
  await a.play('Single'); const first = await c.play('Single');
  assert.equal(await c.play('Single'), first);
  assert.equal((await b.box()).start.length, 1);
});

test('the character a player picked reaches the match server', async (t) => {
  const b = await backend(t), [a, c] = [await b.player('Anna'), await b.player('Carl')];
  assert.equal((await b.post('/api/look', { character: 'timewatch.items.char.nobody' }, a.token)).status, 400);
  const l = await b.post('/api/look', { character: 'timewatch.items.char.levka', style: 'made.up' }, a.token);
  assert.equal(l.character, 'timewatch.items.char.levka'); assert.match(l.style, /^timewatch\.items\.style\.levka\./);
  await a.play('Single'); await c.play('Single');
  const [m] = (await b.box()).start;
  assert.equal(m.roster.find((x) => x.name === 'Anna').character, 'timewatch.items.char.levka');
  assert.equal(m.roster.find((x) => x.name === 'Carl').character, '');
});

test('duos need four players and make two teams of two', async (t) => {
  const b = await backend(t), ps = [];
  for (const n of ['One', 'Two', 'Three', 'Four']) ps.push(await b.player(n));
  for (const p of ps.slice(0, 3)) await p.play('Party2v2');
  assert.equal((await b.box()).start.length, 0);
  await ps[3].play('Party2v2');
  const [m] = (await b.box()).start;
  assert.equal(m.size, 2); assert.deepEqual(m.roster.map((p) => p.team).sort(), [0, 0, 1, 1]);
});

test('no room: they keep searching; a match that never starts puts them back', async (t) => {
  const b = await backend(t, 1), ps = [];
  for (const n of ['One', 'Two', 'Three', 'Four']) ps.push(await b.player(n));
  const tk = [];
  for (const p of ps) tk.push(await p.play('Single'));
  const s = (await b.box()).start;
  assert.equal(s.length, 1);
  assert.equal((await ps[3].poll(tk[3])).Status, 'SEARCHING');
  assert.deepEqual((await b.box([{ id: s[0].id, state: 'closed', error: 'crashed' }])).stop, [s[0].id]);
  assert.match((await ps[0].poll(tk[0])).Status, /PLACING|SEARCHING/);
  assert.equal((await b.box()).start.length, 1);
});

test('a team that leaves gives up', async (t) => {
  const b = await backend(t), [a, c] = [await b.player('Anna'), await b.player('Carl')];
  await a.play('Single'); await c.play('Single');
  const [m] = (await b.box()).start, anna = m.roster.find((p) => p.name === 'Anna');
  const r = await b.box([{ id: m.id, state: 'playing', port: 1, joined: ['Anna', 'Carl'], left: ['Anna'] }]);
  assert.deepEqual(r.cmd, [{ id: m.id, cmd: `forfeit ${anna.team}` }]);
  assert.deepEqual((await b.box([{ id: m.id, state: 'playing', port: 1, left: ['Anna'] }])).cmd, []);
  const end = await b.post(`/m/${m.id}.${m.secret}/server-matchresult`, { matchresult: { winnerTeam: [{ userId: c.id }], loserTeam: [], endGameReason: 'Forfeit' } });
  assert.equal(end[a.id].new.xp, gameXp(100));
  assert.equal((await b.post('/api/me', {}, a.token)).stats.casualSingleLosses, 1);
});

test('custom rooms: settings, code, join', async (t) => {
  const b = await backend(t), [a, c, d] = [await b.player('Anna'), await b.player('Carl'), await b.player('Dave')];
  const { matchingticket } = await a.g('lobby-steam', { lobbyid: 'x', matchData: JSON.stringify({ levelName: 'Level_NordicArena', playerCountPerTeam: 1, cloneCount: 2, levelGoal: 5, isRematchEnabled: true, teams: [{ playersIDs: [a.id] }, { playersIDs: [] }] }) });
  const [m] = (await b.box()).start;
  assert.equal(m.map, 'nordic'); assert.deepEqual(m.settings, { Clones: 2, Goal: 5, Rematch: 1 });
  assert.equal((await a.g('gamesession-poll', { ticketid: matchingticket })).Status, 'PENDING');
  await b.box([{ id: m.id, state: 'ready', port: 17801 }]);
  assert.equal((await a.g('gamesession-poll', { ticketid: matchingticket })).Status, 'FULFILLED');
  const code = (await b.post('/api/me', {}, a.token)).lobby?.code || '';
  assert.match(code, /^\d{4}$/);
  assert.equal(join(b, c, '0000') !== "", true);
  assert.equal(join(b, c, code), "");
  const tk = await c.play('RankedSingles');
  assert.equal((await c.poll(tk)).Port, 17801);
  assert.deepEqual((await b.box([{ id: m.id, state: 'ready', port: 17801 }])).start[0].roster.map((p) => [p.name, p.team]), [['Anna', 0], ['Carl', 1]]);
  assert.equal(join(b, d, code), 'That room is full.');
  const r = await result(b, m, [a], [c]);
  assert.equal(r[a.id].new.scoreEntry.score, 0, 'custom matches do not change the rating');
});

test('accounts: no passwords, sign-in codes, bans, one game at a time, nobody else in', async (t) => {
  const b = await backend(t), a = await b.player('Anna');
  assert.match((await b.post('/api/register', { name: 'anna' })).error, /taken/);
  assert.equal((await b.post('/api/register', { name: 'x y' })).status, 400);
  assert.equal((await b.post('/api/login', { name: 'Anna' })).status, 401);
  assert.equal((await b.post('/api/login', { code: 'AAAA-AAAA' })).status, 401);
  const { code } = await b.post('/api/code', {}, a.token);
  const { token } = await b.post('/api/login', { code: code.toLowerCase() });
  assert.ok(token);
  assert.equal((await b.post('/api/login', { code })).status, 401, 'a code works once');
  const { session } = await b.post('/api/session', {}, token);
  assert.equal((await a.g('player-profile', {})).success, false, 'the first game is signed out');
  assert.equal((await b.post(`/p/${session}/player-profile`)).userId, a.id);
  assert.equal((await b.post('/p/nonsense/login-userpass', { userName: 'Anna' })).success, false);
  assert.equal((await b.post('/api/me', {}, session)).status, 401, 'a game session is not a launcher sign-in');
  assert.equal((await b.post('/api/agent', { key: 'wrong', id: 'x' })).status, 401);
  assert.equal((await b.post('/api/admin/overview', {}, token)).status, 401);
  assert.equal((await b.post('/api/admin/constructor', {}, token)).status, 401);
  assert.equal((await b.post('/m/x.y/server-matchresult', {})).status, 403);
  const again = (await b.admin('sign-in-code', { id: a.id })).code;
  assert.equal((await b.post('/api/me', {}, token)).status, 401);
  assert.ok((await b.post('/api/login', { code: again })).token);
  const last = (await b.admin('sign-in-code', { id: a.id })).code;
  const kept = (await b.post('/api/login', { code: last })).token;
  const { session: game } = await b.post('/api/session', {}, kept);
  await b.admin('ban', { id: a.id, banned: true, reason: 'cheating' });
  const me = await b.post('/api/me', {}, kept);
  assert.equal(me.banned, true, 'the launcher stays signed in and shows the ban'); assert.equal(me.banReason, 'cheating');
  assert.equal((await b.post('/api/session', {}, kept)).status, 403, 'no new game while banned');
  assert.equal((await b.post(`/p/${game}/player-profile`)).success, false, 'the running game is signed out');
  await b.admin('ban', { id: a.id, banned: false });
  assert.equal((await b.post('/api/me', {}, kept)).banned, false);
  assert.ok((await b.post('/api/session', {}, kept)).session);
  const all = JSON.stringify(await b.admin('overview'));
  assert.ok(!/passwordHash|agentKey/.test(all));
});

test('friends: request, accept, remove', async (t) => {
  const b = await backend(t), [a, c] = [await b.player('Anna'), await b.player('Carl')];
  assert.equal((await b.post('/api/friend-add', { name: 'nobody' }, a.token)).status, 400);
  assert.equal((await b.post('/api/friend-add', { name: 'anna' }, a.token)).error, 'That is you.');
  await b.post('/api/friend-add', { name: 'carl' }, a.token);
  assert.deepEqual((await b.post('/api/me', {}, c.token)).requests, ['Anna']);
  assert.deepEqual((await b.post('/api/me', {}, a.token)).sent, ['Carl']);
  await b.post('/api/friend-accept', { name: 'Anna' }, c.token);
  const f = (await b.post('/api/me', {}, a.token)).friends;
  assert.equal(f[0].name, 'Carl'); assert.equal(f[0].online, true);
  await b.post('/api/friend-remove', { name: 'Anna' }, c.token);
  assert.deepEqual((await b.post('/api/me', {}, a.token)).friends, []);
});

test('parties: 1v1 against each other, a duo team, the leader custom room', async (t) => {
  const b = await backend(t), [a, c, d, e] = [await b.player('Anna'), await b.player('Carl'), await b.player('Dave'), await b.player('Erin')];
  const friends = async (x, y) => { await b.post('/api/friend-add', { name: y.name }, x.token); await b.post('/api/friend-accept', { name: x.name }, y.token); };
  await friends(a, c);
  assert.match((await b.post('/api/party-invite', { name: 'Dave' }, a.token)).error, /friends/);
  await b.post('/api/party-invite', { name: 'Carl' }, a.token);
  assert.deepEqual((await b.post('/api/me', {}, c.token)).partyInvites, ['Anna']);
  await b.post('/api/party-accept', { name: 'Anna' }, c.token);
  assert.deepEqual((await b.post('/api/me', {}, c.token)).party.members.map((x) => x.name), ['Anna', 'Carl']);
  // 1v1: the leader's mode; ranked turns into a match among friends that does not change ratings
  await c.play('Single'); await a.play('RankedSingles');
  let [m] = (await b.box()).start;
  assert.deepEqual(m.roster.map((x) => [x.name, x.team]), [['Anna', 0], ['Carl', 1]]);
  await b.box([{ id: m.id, state: 'closed' }]);
  // duos: the party is one team, against two players on their own
  await d.play('Party2v2'); await e.play('Party2v2');
  await a.play('Party2v2'); await c.play('Party2v2');
  [m] = (await b.box()).start.filter((x) => x.size === 2);
  assert.deepEqual(m.roster.map((x) => [x.name, x.team]).sort(), [['Anna', 0], ['Carl', 0], ['Dave', 1], ['Erin', 1]]);
  await b.box([{ id: m.id, state: 'closed' }]);
  // custom: the leader's room
  await a.g('lobby-steam', { lobbyid: 'z', matchData: JSON.stringify({ levelName: 'Level_Chronos', playerCountPerTeam: 1, teams: [{ playersIDs: [a.id] }, { playersIDs: [] }] }) });
  const room = (await b.post('/api/me', {}, a.token)).lobby?.code || '';
  assert.equal((await b.post('/api/me', {}, c.token)).room, room);
  await b.post('/api/party-leave', {}, c.token);
  assert.equal((await b.post('/api/me', {}, a.token)).party, null);
});

test('admin accounts: own username and password, first account only from this PC', async (t) => {
  const b = await backend(t);
  assert.equal((await b.post('/api/admin/login', { username: 'boss', password: 'wrong-password' })).status, 401);
  assert.equal((await b.post('/api/admin/login', { username: 'BOSS', password: 'admin-pass-1' })).username, 'boss');
  assert.equal((await b.post('/api/admin/create-first', { username: 'x', password: 'whatever12' })).status, 409);
  assert.equal((await b.admin('my-account', { current: 'nope', username: 'chief' })).error, 'Your current password is wrong.');
  assert.equal((await b.admin('my-account', { current: 'admin-pass-1', password: 'short' })).status, 400);
  const tok = (await b.post('/api/admin/login', { username: 'boss', password: 'admin-pass-1' })).token;
  assert.equal((await b.post('/api/admin/my-account', { current: 'admin-pass-1', username: 'chief', password: 'new-password-2' }, tok)).username, 'chief');
  assert.equal((await b.post('/api/admin/login', { username: 'boss', password: 'admin-pass-1' })).status, 401);
  const chief = (await b.post('/api/admin/login', { username: 'chief', password: 'new-password-2' })).token;
  assert.ok(chief);
  await b.post('/api/admin/add-admin', { username: 'helper', password: 'helper-pass-3' }, chief);
  assert.deepEqual((await b.post('/api/admin/accounts', {}, chief)).admins, ['chief', 'helper']);
  assert.equal((await b.post('/api/admin/remove-admin', { username: 'chief' }, chief)).status, 400);
  await b.post('/api/admin/remove-admin', { username: 'helper' }, chief);
  assert.equal((await b.post('/api/admin/login', { username: 'helper', password: 'helper-pass-3' })).status, 401);
  const json = JSON.stringify(await b.post('/api/admin/overview', {}, chief));
  assert.ok(!/passwordHash/.test(json));
});

test('admin: the first account is made on the page, from this PC only', async (t) => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-first-'));
  fs.writeFileSync(path.join(dir, 'catalog.json'), CATALOG);   // its own item list: CI has no backend/data
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ agentKey: 'k' }));
  const b = createServer({ dir });
  await new Promise((d) => b.server.listen(0, '127.0.0.1', d));
  t.after(() => { b.server.closeAllConnections(); b.server.close(); });
  const url = `http://127.0.0.1:${b.server.address().port}/api/admin/`;
  const post = async (w, body) => (await fetch(url + w, { method: 'POST', body: JSON.stringify(body) })).json();
  assert.deepEqual(await post('state', {}), { needsAccount: true, here: true });
  // through a proxy on this PC it counts as another PC: the setup code is needed
  const far = async (w, body) => (await fetch(url + w, { method: 'POST', body: JSON.stringify(body), headers: { 'X-Forwarded-For': '203.0.113.9' } })).json();
  assert.equal((await far('state', {})).here, false);
  assert.match(b.store.config.setupCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.match((await far('create-first', { username: 'thief', password: 'long-enough-1' })).error, /setup code/);
  assert.match((await far('create-first', { username: 'me', password: 'long-enough-1', setup: b.store.config.setupCode.toLowerCase() })).error, /Usernames/);
  assert.match((await post('create-first', { username: 'me', password: 'long-enough-1' })).error, /Usernames/);
  assert.ok((await post('create-first', { username: 'owner', password: 'long-enough-1' })).token);
  assert.equal((await post('state', {})).needsAccount, false);
  assert.equal(b.store.config.setupCode, undefined);
});

test('a server machine that cannot run matches gets none', async (t) => {
  const b = await backend(t), [a, c] = [await b.player('Anna'), await b.player('Carl')];
  await b.post('/api/agent', { key: 'k', id: 'box', name: 'Box', capacity: 4, problem: 'Windows parts are missing', matches: [] });
  const ta = await a.play('Single'); await c.play('Single');
  assert.equal((await a.poll(ta)).Status, 'SEARCHING');
  assert.equal((await b.admin('overview', {})).boxes[0].problem, 'Windows parts are missing');
  await b.box();
  assert.equal((await a.poll(ta)).Status, 'PLACING');
});

test('the log of a match server: who joined, who left', async () => {
  const { newLog, takeLine } = await import('../../agent/match-log.mjs');
  const l = newLog();
  for (const x of ['AFluxPlayerController::BeginPlay() FluxPlayerController BeginPlay FluxPlayerControllerBP_C_1, Role=ROLE_Authority', '[PlayerInfoInit] No Teams data found in match settings. Player Anna with userId= will default to Team0', 'LogNet: Join succeeded: Anna',
    'FluxPlayerController BeginPlay FluxPlayerControllerBP_C_2, Role=ROLE_Authority', '[PlayerInfoInit] No Teams data. Player Carl with userId=x will default to Team1', 'LogNet: Join succeeded: Carl',
    'TemporalFlux: Flux capacitor changed state to START', 'Logout() Logout for controller FluxPlayerControllerBP_C_1']) takeLine(l, x);
  assert.deepEqual([...l.joined], ['Anna', 'Carl']); assert.deepEqual([...l.left], ['Anna']); assert.equal(l.started, true);
});

test('the results screen gets the tier being worked on and the next one', async () => {
  const { createMatches } = await import('../src/matches.mjs');
  const tiers = Array.from({ length: 3 }, (_, i) => ({ pointsRequired: (i + 1) * 100, rewards: [] }));
  const store = { log() {}, savePlayers() {}, saveHistory() {}, history: [], players: {} };
  const m = createMatches(store, tiers);
  const play = (points) => {
    store.players.a = { userId: 'a', userName: 'Anna', battlePoints: points, stats: { casualElo: 1000, rankedElo: 1000 } };
    return m.result({ id: 'x', players: [{ userId: 'a', team: 0 }], size: 1 }, { matchresult: { winnerTeam: [{ userId: 'a' }] } }).a.new.rewardTrack;
  };
  assert.deepEqual(play(0), { currentTierNumber: 0, previousTierNumber: 1, previousTierRequiredPoints: 0, tiers: tiers.slice(0, 2) }, 'the game shows 0 -> 1');
  assert.deepEqual(play(190), { currentTierNumber: 2, previousTierNumber: 2, previousTierRequiredPoints: 100, tiers: tiers.slice(1, 3) }, 'reaching tier 2: still drawn from where it began');
  assert.equal(play(250).tiers.length, 1);
  assert.deepEqual(play(300).tiers, [], 'nothing left');
});

test('an admin stays signed in when the backend restarts', async () => {
  const dir = dataDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ admins: [{ username: 'boss', passwordHash: hashPassword('admin-pass-1') }], agentKey: 'k' }));
  const run = async (use) => {
    const b = createServer({ dir });
    await new Promise((d) => b.server.listen(0, '127.0.0.1', d));
    const post = async (p, body, token = '') => { const r = await fetch(`http://127.0.0.1:${b.server.address().port}/api/admin/${p}`, { method: 'POST', body: JSON.stringify(body), headers: { Authorization: `Bearer ${token}` } }); return { status: r.status, ...(await r.json()) }; };
    try { return await use(post); } finally { b.server.closeAllConnections(); await new Promise((d) => b.server.close(d)); }
  };
  const { token } = await run((post) => post('login', { username: 'boss', password: 'admin-pass-1' }));
  assert.ok(!fs.readFileSync(path.join(dir, 'admin-sessions.json'), 'utf8').includes(token), 'kept hashed');
  assert.equal((await run((post) => post('accounts', {}, token))).me, 'boss');
  assert.equal((await run((post) => post('accounts', {}, 'made-up'))).status, 401);
  assert.equal((await run((post) => post('accounts', {}, 'constructor'))).status, 401);
});

test('room codes: never shared, never reused, and gone when the match is over', async (t) => {
  const b = await backend(t, 8), [a, c, d] = [await b.player('Anna'), await b.player('Carl'), await b.player('Dora')];
  const host = (p, lobbyid) => p.g('lobby-steam', { lobbyid, matchData: { levelName: 'Level_QuantumArena_C', matchType: 'CustomMatch', playerCountPerTeam: 1 } });
  const code = async (p) => (await b.post('/api/me', {}, p.token)).lobby?.code || '';
  await host(a, 'one'); await host(c, 'two');
  const [one, two] = [await code(a), await code(c)];
  assert.match(one, /^\d{4}$/); assert.notEqual(one, two);
  // Dora types Anna's code and waits; Anna makes a new room: new code, and the old one leads nowhere
  join(b, d, one);
  await host(a, 'three');
  const three = await code(a);
  assert.ok(three && three !== one && three !== two);
  assert.equal((await b.post('/api/me', {}, d.token)).room, '');
  assert.equal(join(b, d, one), 'There is no room with that code.');
  // the match ends: its code ends with it, even while its server is still open
  const m = (await b.box()).start.find((x) => x.roster.some((r) => r.name === 'Carl'));
  await b.box([{ id: m.id, state: 'playing', port: 17800 }]);
  join(b, d, two);
  await result(b, m, [c], []);
  assert.equal(await code(c), '');
  assert.equal((await b.post('/api/me', {}, d.token)).room, '');
  assert.equal(join(b, d, two) !== "", true);
  // many rooms in a row: never a code twice
  const seen = new Set([one, two, three]);
  for (let i = 0; i < 60; i++) { await host(a, 'x' + i); const x = await code(a); assert.ok(x && !seen.has(x)); seen.add(x); await b.box(); }
});

test('a room before the match: seats, kicking, and Start takes them along', async (t) => {
  const b = await backend(t), [a, c, d] = [await b.player('Anna'), await b.player('Carl'), await b.player('Dora')];
  const lobby = async (p) => (await b.post('/api/me', {}, p.token)).lobby;
  await b.post('/api/room-open', {}, a.token);
  const { code, mine, started } = await lobby(a);
  assert.match(code, /^\d{4}$/); assert.ok(mine); assert.equal(started, false);
  await b.post('/api/room-open', {}, a.token);
  assert.equal((await lobby(a)).code, code, 'opening it again keeps the room');
  join(b, c, code); join(b, d, code);
  const seats = async () => Object.fromEntries((await lobby(a)).seats.map((s) => [s.name, s.team]));
  assert.deepEqual(await seats(), { Anna: 0, Carl: 1, Dora: 0 });
  await b.post('/api/room-seat', { team: 1 }, d.token);
  assert.deepEqual(await seats(), { Anna: 0, Carl: 1, Dora: 1 });
  await b.post('/api/room-seat', { team: 1 }, a.token);   // alone on team 1, team 2 is full: changes places with someone there
  assert.deepEqual(await seats(), { Anna: 1, Carl: 0, Dora: 1 });
  await b.post('/api/room-seat', { team: 0 }, a.token);
  assert.deepEqual(await seats(), { Anna: 0, Carl: 0, Dora: 1 });
  assert.equal((await b.post('/api/room-kick', { name: 'Anna' }, c.token)).status, 400, 'only the host');
  await b.post('/api/room-kick', { name: 'Carl' }, a.token);
  assert.equal(await lobby(c), null);
  // Start, in the game: the seats are the teams
  const r = await a.g('lobby-steam', { lobbyid: 'x', matchData: { matchType: 'CustomMatch', levelName: 'Level_QuantumArena_C', playerCountPerTeam: 1, teams: [{ playersIDs: [a.id] }, { playersIDs: [] }] } });
  const [m] = (await b.box()).start;
  assert.deepEqual(m.roster.map((x) => [x.name, x.team]), [['Anna', 0], ['Dora', 1]]);
  assert.equal((await lobby(a)).code, code);
  await b.box([{ id: m.id, state: 'ready', port: 17800, joined: [] }]);
  const td = await d.play('Single');
  assert.equal((await d.poll(td)).Status, 'COMPLETED');
  assert.equal((await a.g('gamesession-poll', { ticketid: r.matchingticket })).Status, 'FULFILLED');
  await b.box([{ id: m.id, state: 'ready', port: 17800, joined: ['Dora'] }]);
  assert.equal((await b.post('/api/room-seat', { team: 0 }, d.token)).error, 'You are already in the match.');
});

test('a room whose host leaves is gone; nobody in it goes anywhere', async (t) => {
  const b = await backend(t), [a, c] = [await b.player('Anna'), await b.player('Carl')];
  await b.post('/api/room-open', {}, a.token);
  for (const who of [a, c]) {   // two players: switching swaps them, whoever presses it
    join(b, c, (await b.post('/api/me', {}, a.token)).lobby.code);
    const teams = async () => Object.fromEntries((await b.post('/api/me', {}, a.token)).lobby.seats.map((s) => [s.name, s.team])), was = await teams();
    await b.post('/api/room-seat', { team: 1 - was[who.name] }, who.token);
    assert.deepEqual(await teams(), { Anna: was.Carl, Carl: was.Anna });
  }
  const code = (await b.post('/api/me', {}, a.token)).lobby.code;
  join(b, c, code);
  const ticket = await c.play('Single');
  assert.equal((await c.poll(ticket)).Status, 'SEARCHING', 'not started: Play is an ordinary search');
  await c.g('matchmaking-stop', { ticketid: ticket });
  await b.post('/api/room-leave', {}, a.token);
  const me = await b.post('/api/me', {}, c.token);
  assert.equal(me.lobby, null); assert.equal(me.room, '');
});

test('leaving a custom match touches no other match', async (t) => {
  const b = await backend(t, 8), [a, c, d, e] = [await b.player('Anna'), await b.player('Carl'), await b.player('Dora'), await b.player('Emil')];
  const host = (p, lobbyid) => p.g('lobby-steam', { lobbyid, matchData: { levelName: 'Level_QuantumArena_C', matchType: 'CustomMatch', playerCountPerTeam: 1 } });
  const lobby = async (p) => (await b.post('/api/me', {}, p.token)).lobby;
  await b.post('/api/room-open', {}, a.token); await b.post('/api/room-open', {}, d.token);
  assert.equal(join(b, c, (await lobby(a)).code), ''); assert.equal(join(b, e, (await lobby(d)).code), '');
  await host(a, 'one'); await host(d, 'two');
  const start = (await b.box()).start, of = (n) => start.find((m) => m.roster.some((r) => r.name === n));
  const one = of('Anna'), two = of('Dora');
  const both = (first) => b.box([{ id: one.id, port: 17800, joined: ['Anna', 'Carl'], ...first }, { id: two.id, state: 'playing', port: 17801, joined: ['Dora', 'Emil'], left: [] }].filter((m) => m.state !== 'gone'));
  const fine = async (why, r) => {
    assert.ok(!r.stop.includes(two.id) && !r.cmd.some((x) => x.id === two.id), why);
    const l = await lobby(e);
    assert.equal(l?.state, 'playing', why); assert.equal(l.seats.length, 2, why);
  };
  await fine('both play', await both({ state: 'playing' }));
  await b.post('/api/room-leave', {}, c.token); await c.g('login-userpass', { userName: 'Carl' });   // Carl's launcher leaves, his game restarts
  const quit = await both({ state: 'playing', left: ['Carl'] });
  await fine('a player left the other match', quit);
  assert.deepEqual(quit.cmd, [{ id: one.id, cmd: 'forfeit 1' }], 'and whoever stayed there wins');
  await b.post('/api/room-leave', {}, a.token); await a.g('matchmaking-stop', { ticketid: 'x' });
  await fine('its host left too', await both({ state: 'playing', left: ['Anna', 'Carl'] }));
  await fine('its server crashed', await both({ state: 'closed', error: 'the match server crashed', left: ['Anna', 'Carl'] }));
  await host(a, 'three');
  await fine('its host made a new one', await both({ state: 'gone' }));
  assert.equal(await lobby(c), null);
  assert.notEqual((await lobby(a)).code, (await lobby(d)).code);
});

test('spectators: everyone in the room sees them, and they are not put into the match', async (t) => {
  const b = await backend(t), [a, c, d] = [await b.player('Anna'), await b.player('Carl'), await b.player('Dora')];
  const lobby = async (p) => (await b.post('/api/me', {}, p.token)).lobby, seats = async (p) => Object.fromEntries((await lobby(p)).seats.map((s) => [s.name, s.team]));
  await b.post('/api/room-open', {}, a.token);
  const { code } = await lobby(a);
  join(b, c, code); join(b, d, code);
  await b.post('/api/room-seat', { team: 2 }, d.token);
  for (const p of [a, c, d]) assert.deepEqual(await seats(p), { Anna: 0, Carl: 1, Dora: 2 });
  await b.post('/api/room-seat', { team: 0 }, d.token);
  assert.deepEqual(await seats(a), { Anna: 0, Carl: 1, Dora: 0 }, 'and back to a team');
  await b.post('/api/room-seat', { team: 2 }, d.token);
  await a.g('lobby-steam', { lobbyid: 'x', matchData: { matchType: 'CustomMatch', levelName: 'Level_QuantumArena_C', playerCountPerTeam: 1 } });
  const [m] = (await b.box()).start;
  assert.equal(m.size, 1);
  assert.deepEqual(m.roster.map((x) => x.name), ['Anna', 'Carl']);
  assert.equal((await b.post('/api/me', {}, d.token)).room, '');
  // the host only watching: whoever starts it plays
  const [e, f] = [await b.player('Emil'), await b.player('Fay')];
  await b.post('/api/room-open', {}, e.token); join(b, f, (await lobby(e)).code);
  await b.post('/api/room-seat', { team: 2 }, e.token);
  await e.g('lobby-steam', { lobbyid: 'y', matchData: { matchType: 'CustomMatch', levelName: 'Level_QuantumArena_C', playerCountPerTeam: 1 } });
  const n = (await b.box()).start.find((x) => x.roster.some((y) => y.name === 'Emil'));
  assert.deepEqual(Object.fromEntries(n.roster.map((x) => [x.name, x.team])), { Emil: 0, Fay: 1 });
});

test('the host\'s Custom Match settings reach everyone in the room, and only the host sets them', async (t) => {
  const b = await backend(t), [a, c] = [await b.player('Anna'), await b.player('Carl')];
  const lobby = async (p) => (await b.post('/api/me', {}, p.token)).lobby;
  await b.post('/api/room-open', {}, a.token);
  join(b, c, (await lobby(a)).code);
  assert.equal((await lobby(c)).rules, '');
  assert.equal((await b.post('/api/room-rules', { rules: '1 Level_QuantumArenaNight\n8 10\n4 1\nnot a rule\n12 x\n3 a;b' }, a.token)).status, 200);
  assert.equal((await lobby(c)).rules, '1 Level_QuantumArenaNight\n8 10\n4 1', 'only well-formed lines');
  assert.equal((await b.post('/api/room-rules', { rules: '4 3' }, c.token)).status, 400, 'a guest cannot');
  assert.equal((await lobby(a)).rules, '1 Level_QuantumArenaNight\n8 10\n4 1');
});
