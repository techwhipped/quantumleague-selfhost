// What the launcher, the server machines and the admin page ask. JSON over HTTP: POST /api/<name>.
import crypto from 'node:crypto';
import { checkPassword, hashPassword, hashToken, keepSetupCode, limiter, newPlayer, sameText } from './store.mjs';
import { adminAllowed, sameSecret } from './security.mjs';

const NAME = /^[A-Za-z0-9_-]{3,16}$/, RESERVED = /^(server|computer|host|admin|qlserver\d*)$/i;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', cleanCode = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const no = (error, status = 400) => ({ status, body: { error } });
const ok = { body: { ok: true } };
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : null);
const LINKS = ['source', 'guide', 'changelog', 'discord'];
const MAX_FRIENDS = 200;

export function createApi(store, matches, game) {
  const tries = limiter(20, 600000), adminTries = limiter(10, 600000), signups = limiter(store.config.signupsPerHour || 5, 3600000);
  const friendTries = limiter(30, 600000), roomTries = limiter(30, 600000), rulesTries = limiter(120, 60000);
  // sign-in codes and admin passwords: also counted across all addresses and per admin name, so many addresses cannot guess together
  const allCodeTries = limiter(300, 600000), adminNameTries = limiter(10, 600000), enrollTries = limiter(10, 600000), agentMisses = limiter(30, 60000);
  const admins = store.adminSessions; // hashed token -> { until, user }
  const endAdminSessions = (user, but = '') => { for (const [t, s] of Object.entries(admins)) if (s.user === user && t !== but) delete admins[t]; store.saveAdminSessions(); };
  // Admin accounts: { username, passwordHash }. An install from before 12-07 had one password and no name: it becomes "admin".
  const ADMIN_NAME = /^[A-Za-z0-9_.-]{3,32}$/;
  if (!Array.isArray(store.config.admins)) {
    store.config.admins = store.config.adminHash ? [{ username: 'admin', passwordHash: store.config.adminHash }] : [];
    delete store.config.adminHash;
  }
  keepSetupCode(store.config); store.saveConfig();
  const adminByName = (n) => store.config.admins.find((a) => a.username.toLowerCase() === String(n || '').toLowerCase());
  function adminSession(username) {
    const t = crypto.randomBytes(24).toString('base64url');
    admins[hashToken(t)] = { until: Date.now() + 12 * 3600000, user: username };
    store.saveAdminSessions();
    return { body: { token: t, username } };
  }
  const badAdmin = (u, p) => !ADMIN_NAME.test(u || '') ? 'Usernames are 3 to 32 letters, numbers, . - or _.' : (typeof p !== 'string' || p.length < 10 || p.length > 200) ? 'The password needs at least 10 characters.' : '';
  // Players have no passwords: the launcher keeps a sign-in, and a code moves it to another PC.
  const codes = new Map(); // code -> { userId, until }
  function newCode(p) {
    for (const [k, x] of codes) if (x.userId === p.userId || x.until < Date.now()) codes.delete(k);
    const code = Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
    codes.set(code, { userId: p.userId, until: Date.now() + 30 * 60000 });
    return code.slice(0, 4) + '-' + code.slice(4);
  }
  // ---- server machines: each has its own credential (machines.json keeps only its hash). A one-time code from the admin page enrolls one.
  // The old shared key (config.agentKey) still works while config.legacyAgentKey is not false, so older machines keep running until updated;
  // a machine that answers with the old key gets its own credential in the answer and uses that from then on.
  const MACHINE = /^[A-Za-z0-9_-]{1,64}$/;
  const legacyKey = () => store.config.legacyAgentKey !== false && !!store.config.agentKey;
  const enrollCodes = new Map(); // hashed code -> { until, by }
  function enrollMachine(id, name, by) {
    const token = crypto.randomBytes(32).toString('base64url');
    store.removedMachines.delete(id);
    store.machines[id] = { name: String(name || id).slice(0, 40), tokenHash: hashToken(token), created: Date.now(), by };
    store.saveMachines(); store.log(`server machine "${store.machines[id].name}" (${id}) enrolled (${by})`);
    return token;
  }
  function machineOf(body, remote) {
    const id = String(body.id || '');
    if (!MACHINE.test(id) || typeof body.token !== 'string') return null;
    let m = own(store.machines, id);
    // not known, or another credential: an installer on this PC may have enrolled it again just now
    if ((!m || !sameSecret(hashToken(body.token), m.tokenHash)) && agentMisses(remote)) { store.reloadMachines(); m = own(store.machines, id); }
    if (!m || !sameSecret(hashToken(body.token), m.tokenHash)) return null;
    if (!m.usedToken) { m.usedToken = Date.now(); store.saveMachines(); } // from now on the shared key no longer speaks for this machine
    return id;
  }
  function removeMachine(id) {
    delete store.machines[id]; store.removedMachines.add(id); store.saveMachines();
    for (const m of matches.matches.values()) if (m.box === id) matches.close(m, 'its server machine was removed');
    matches.boxes.delete(id);
  }
  const online = (p) => Date.now() - (p.lastSeen || 0) < 90000;
  const list = (p, k) => (Array.isArray(p[k]) ? p[k] : (p[k] = []));
  const signedIn = (p) => ({ body: { token: store.newSession(p.userId, 'launcher'), name: p.userName } });

  const anyone = {
    register(b, c) {
      if (!store.config.registration) return no('New accounts are switched off here.');
      if (!NAME.test(b.name || '') || RESERVED.test(b.name)) return no('Names are 3 to 16 letters, numbers, - or _.');
      if (store.byName(b.name)) return no('That name is taken. If it is yours, use a sign-in code.');
      if (!signups(c.remote)) return no('Too many new accounts from this address. Try again in an hour.', 429);
      const p = newPlayer(b.name);
      store.players[p.userId] = p; store.savePlayers(); store.log(`new account: ${p.userName}`);
      return signedIn(p);
    },
    /** A sign-in code (from the player's other PC, or the admin page) works once, for 30 minutes. A banned player can sign in and see why. */
    login(b, c) {
      if (!tries(c.remote) || !allCodeTries('all')) return no('Too many tries. Wait ten minutes.', 429);
      const code = cleanCode(b.code), x = codes.get(code);
      codes.delete(code);
      const p = x && x.until >= Date.now() && store.players[x.userId];
      return p ? signedIn(p) : no('That code is wrong or too old.', 401);
    },
  };

  // what a banned player may still do
  const WHILE_BANNED = new Set(['me', 'code', 'sign-out']);
  const player = {
    me(b, c, p) {
      p.lastSeen = Date.now();
      const m = matches.matchOf(p.userId), searching = [...matches.tickets.values()].filter((t) => t.status === 'SEARCHING' && !t.room);
      const named = (ids) => ids.map((id) => store.players[id]).filter(Boolean);
      return { body: {
        community: store.config.name, news: store.config.news, newsTitle: store.config.newsTitle || '', links: Object.fromEntries(LINKS.map((k) => [k, store.config.links?.[k] || ''])),
        name: p.userName, level: p.level, xp: p.xp, coins: p.coins, stats: p.stats,
        banned: !!p.banned, banReason: p.banned ? p.banReason || '' : '', bannedAt: p.banned ? p.bannedAt || 0 : 0,
        room: p.room && matches.rooms.has(p.room) ? p.room : '', lobby: matches.roomView(p.userId), match: m ? matches.view(m) : null,
        online: Object.values(store.players).filter((x) => online(x) && !x.banned).map((x) => x.userName).sort(),
        servers: [...matches.boxes.values()].filter(matches.boxUp).map((x) => ({ name: x.name, running: matches.running(x), capacity: x.capacity, paused: x.paused || !!x.problem })),
        activeMatches: [...matches.matches.values()].filter((x) => ['ready', 'playing'].includes(x.state)).length,
        queues: ['Casual solos', 'Casual duos', 'Ranked solos', 'Ranked duos'].map((name, i) => ({ name, need: i % 2 ? 4 : 2, searching: searching.filter((t) => t.ranked === i > 1 && t.size === 1 + i % 2).length })),
        friends: named(list(p, 'friends')).map((x) => ({ id: x.userId, face: (x.look?.character || '').split('.').pop(), name: x.userName, online: online(x) && !x.banned, playing: !!matches.matchOf(x.userId), level: x.level })).sort((a, b) => b.online - a.online || a.name.localeCompare(b.name)),
        requests: named(list(p, 'requests')).map((x) => x.userName),
        sent: named(list(p, 'sent')).map((x) => x.userName),
        party: matches.party.view(p.userId), partyInvites: matches.party.invitesFor(p.userId).map((u) => store.players[u]?.userName).filter(Boolean),
        history: store.history.filter((h) => h.players.some((x) => x.name === p.userName)).slice(0, 20),
      } };
    },
    /** The character the player picked in their game (their launcher reads it); match servers give it to them. */
    look(b, c, p) {
      const l = game.look(String(b.character || ''), String(b.style || ''));
      if (!l) return no('Unknown character.');
      if (p.look?.character !== l.character || p.look?.style !== l.style) { p.look = l; store.savePlayers(); }
      return { body: l };
    },
    session: (b, c, p) => ({ body: { session: store.newSession(p.userId, 'game'), name: p.userName } }),
    leaderboard: (b) => ({ body: { entries: game.leaderboard(b.kind === 'casual' ? 'casual' : 'ranked', b.size === 'Doubles' ? 'Doubles' : 'Single').slice(0, 50).map(({ userId, ...x }) => x) } }),
    'room-leave': (b, c, p) => { matches.leaveRoom(p); return ok; },
    'room-open': (b, c, p) => { if (!roomTries(p.userId)) return no('Too many rooms. Wait ten minutes.', 429); const e = matches.openRoom(p); return e ? no(e) : ok; },
    'room-rules': (b, c, p) => { if (!rulesTries(p.userId)) return no('Too many changes. Wait a minute.', 429); const e = matches.setRules(p, b.rules); return e ? no(e) : ok; },
    'room-seat': (b, c, p) => { const e = matches.takeSeat(p, b.team); return e ? no(e) : ok; },
    'room-kick': (b, c, p) => { const o = store.byName(b.name || ''), e = o ? matches.kickFromRoom(p, o) : ''; return e ? no(e) : ok; },
    code: (b, c, p) => ({ body: { code: newCode(p) } }),
    /** Signs this launcher out for real (its sign-in stops working) and gives the code to sign back in. */
    'sign-out': (b, c, p) => { const code = newCode(p); store.dropSession(c.token); return { body: { code } }; },
    // ---- parties: friends who go into matches together ----
    'party-invite'(b, c, p) {
      if (!friendTries(p.userId)) return no('Slow down a little.', 429);
      const o = store.byName(b.name || '');
      if (!o || o.banned) return no('There is no player with that name.');
      if (!list(p, 'friends').includes(o.userId)) return no('You can invite your friends.');
      const e = matches.party.invite(p.userId, o.userId); return e ? no(e) : ok;
    },
    'party-accept'(b, c, p) { const o = store.byName(b.name || ''); const e = o ? matches.party.accept(p.userId, o.userId) : 'That invite is gone.'; return e ? no(e) : ok; },
    'party-decline'(b, c, p) { const o = store.byName(b.name || ''); if (o) matches.party.decline(p.userId, o.userId); return ok; },
    'party-leave'(b, c, p) { matches.party.leave(p.userId); return ok; },
    'party-kick'(b, c, p) { const o = store.byName(b.name || ''); const e = o ? matches.party.kick(p.userId, o.userId) : ''; return e ? no(e) : ok; },
    // ---- friends: a request, accepted by the other player ----
    'friend-add'(b, c, p) {
      if (!friendTries(p.userId)) return no('Slow down a little.', 429);
      const o = store.byName(b.name || '');
      if (!o || o.banned) return no('There is no player with that name.');
      if (o.userId === p.userId) return no('That is you.');
      if (list(p, 'friends').includes(o.userId)) return no(`${o.userName} is already your friend.`);
      if (list(p, 'friends').length >= MAX_FRIENDS) return no('Your friends list is full.');
      if (list(p, 'requests').includes(o.userId)) return player['friend-accept']({ name: o.userName }, c, p); // they asked first
      if (!list(o, 'requests').includes(p.userId)) { list(o, 'requests').push(p.userId); list(p, 'sent').push(o.userId); }
      if (list(o, 'requests').length > 100) list(o, 'requests').shift();
      store.savePlayers();
      return ok;
    },
    'friend-accept'(b, c, p) {
      const o = store.byName(b.name || '');
      if (!o || !list(p, 'requests').includes(o.userId)) return no('That request is gone.');
      p.requests = p.requests.filter((x) => x !== o.userId); o.sent = list(o, 'sent').filter((x) => x !== p.userId);
      if (!list(p, 'friends').includes(o.userId)) p.friends.push(o.userId);
      if (!list(o, 'friends').includes(p.userId)) o.friends.push(p.userId);
      store.savePlayers();
      return ok;
    },
    /** Removes a friend, declines their request, or takes back one you sent. */
    'friend-remove'(b, c, p) {
      const o = store.byName(b.name || '');
      if (!o) return ok;
      for (const [x, y] of [[p, o], [o, p]]) for (const k of ['friends', 'requests', 'sent']) x[k] = list(x, k).filter((id) => id !== y.userId);
      store.savePlayers();
      return ok;
    },
  };

  const admin = {
    overview: () => ({ body: {
      name: store.config.name, news: store.config.news, newsTitle: store.config.newsTitle || '', registration: store.config.registration, links: Object.fromEntries(LINKS.map((k) => [k, store.config.links?.[k] || ''])),
      boxes: [...matches.boxes.values()].map((x) => ({ id: x.id, name: x.name, up: matches.boxUp(x), running: matches.running(x), capacity: x.capacity, paused: x.paused, problem: x.problem, address: x.address || x.remote })),
      matches: [...matches.matches.values()].filter((m) => m.state !== 'closed').map(matches.view),
      searching: [...matches.tickets.values()].filter((t) => t.status === 'SEARCHING').map((t) => ({ name: store.players[t.userId]?.userName, ranked: t.ranked, size: t.size, since: t.created })),
      players: Object.values(store.players).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0)).map((p) => ({ id: p.userId, name: p.userName, banned: !!p.banned, banReason: p.banReason || '', online: online(p), lastSeen: p.lastSeen, created: p.created, level: p.level, ranked: p.stats.rankedElo, casual: p.stats.casualElo })),
      history: store.history.slice(0, 50),
      legacyKey: legacyKey(),
      machines: Object.entries(store.machines).map(([id, m]) => ({ id, name: m.name, created: m.created, by: m.by, updated: !!m.usedToken || m.by !== 'shared key', connected: matches.boxes.has(id) && matches.boxUp(matches.boxes.get(id)) })),
    } }),
    settings(b) {
      if (typeof b.name === 'string' && b.name.trim()) store.config.name = b.name.trim().slice(0, 40);
      if (typeof b.news === 'string') store.config.news = b.news.slice(0, 2000);
      if (typeof b.newsTitle === 'string') store.config.newsTitle = b.newsTitle.slice(0, 80);
      if (typeof b.registration === 'boolean') store.config.registration = b.registration;
      if (b.links && typeof b.links === 'object') {
        const bad = LINKS.find((k) => b.links[k] && !/^https:\/\/[^\s"<>]{3,300}$/.test(b.links[k]));
        if (bad) return no(`The ${bad} link must start with https://`);
        store.config.links = Object.fromEntries(LINKS.map((k) => [k, String(b.links[k] || '')]));
      }
      store.saveConfig();
      return ok;
    },
    /** Banned: their game is signed out and they cannot play; their launcher stays signed in and shows the reason. */
    ban(b) {
      const p = own(store.players, b.id);
      if (!p) return no('No such player.');
      p.banned = !!b.banned;
      p.banReason = p.banned ? String(b.reason || '').slice(0, 300) : '';
      p.bannedAt = p.banned ? Date.now() : 0;
      if (p.banned) { store.dropSessions(p.userId, 'game'); matches.cancelSearches(p.userId); matches.party.leave(p.userId); matches.leaveRoom(p); }
      store.savePlayers(); store.log(`admin: ${p.userName} ${p.banned ? `banned${p.banReason ? ` (${p.banReason})` : ''}` : 'unbanned'}`);
      return ok;
    },
    /** For a player who lost their sign-in. Their old sign-ins stop working. */
    'sign-in-code'(b) {
      const p = own(store.players, b.id);
      if (!p) return no('No such player.');
      store.dropSessions(p.userId); store.log(`admin: sign-in code for ${p.userName}`);
      return { body: { code: newCode(p) } };
    },
    'end-match'(b) {
      const m = matches.matches.get(b.id);
      if (!m) return no('No such match.');
      if (b.winner === 0 || b.winner === 1) m.cmd = `end ${b.winner}`; else matches.close(m, 'ended by the admin');
      return ok;
    },
    pause(b) { const x = matches.boxes.get(b.id); if (!x) return no('No such server machine.'); x.paused = !!b.paused; return ok; },
    /** The old shared key: shown only while it is still accepted. */
    'agent-key': () => (legacyKey() ? { body: { key: store.config.agentKey } } : no('The shared key is switched off. Add machines with a one-time code.')),
    /** A one-time code that enrolls one new server machine, for 30 minutes. */
    'machine-code'(b, c) {
      for (const [k, x] of enrollCodes) if (x.until < Date.now()) enrollCodes.delete(k);
      const code = Array.from({ length: 12 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
      enrollCodes.set(hashToken(code), { until: Date.now() + 30 * 60000, by: c.admin });
      store.log(`admin ${c.admin}: enrollment code for a new server machine`);
      return { body: { code: code.match(/.{4}/g).join('-') } };
    },
    machines: () => ({ body: { legacyKey: legacyKey(), machines: Object.entries(store.machines).map(([id, m]) => ({ id, name: m.name, created: m.created, connected: matches.boxes.has(id) && matches.boxUp(matches.boxes.get(id)) })) } }),
    /** Its credential stops working at once and its matches close. It can come back only with a new code. */
    'machine-remove'(b, c) {
      const id = String(b.id || '');
      if (!own(store.machines, id)) return no('No such server machine.');
      store.log(`admin ${c.admin}: removed server machine ${store.machines[id].name} (${id})`);
      removeMachine(id);
      return ok;
    },
    /** Switches the old shared key off for good (machines then need their own credential), or on again. */
    'legacy-key'(b, c) {
      store.config.legacyAgentKey = !!b.on;
      if (b.on && !store.config.agentKey) store.config.agentKey = crypto.randomBytes(24).toString('base64url');
      store.saveConfig(); store.log(`admin ${c.admin}: the shared server machine key is ${b.on ? 'on' : 'off'}`);
      return ok;
    },
    /** Ends this admin sign-in. */
    logout: (b, c) => { delete admins[hashToken(c.token)]; store.saveAdminSessions(); return ok; },
    // ---- admin accounts ----
    accounts: (b, c) => ({ body: { me: c.admin, admins: store.config.admins.map((a) => a.username) } }),
    /** Your own username and/or password; needs your current password. Other admin sessions of yours end. */
    async 'my-account'(b, c) {
      const a = adminByName(c.admin);
      if (!(await checkPassword(b.current || '', a.passwordHash))) return no('Your current password is wrong.');
      const username = b.username ? String(b.username) : a.username, password = b.password ? String(b.password) : '';
      if (!ADMIN_NAME.test(username)) return no(badAdmin(username, 'x'.repeat(10)));
      if (password && badAdmin(username, password)) return no(badAdmin(username, password));
      if (username.toLowerCase() !== a.username.toLowerCase() && adminByName(username)) return no('That username is taken.');
      const old = a.username;
      a.username = username;
      if (password) a.passwordHash = hashPassword(password);
      store.saveConfig(); store.log(`admin ${old}: account changed${old !== username ? ` (now ${username})` : ''}${password ? ', new password' : ''}`);
      endAdminSessions(old, hashToken(c.token));
      admins[hashToken(c.token)].user = username;
      return { body: { ok: true, username } };
    },
    'add-admin'(b, c) {
      const e = badAdmin(b.username, b.password);
      if (e) return no(e);
      if (adminByName(b.username)) return no('That username is taken.');
      store.config.admins.push({ username: b.username, passwordHash: hashPassword(b.password) });
      store.saveConfig(); store.log(`admin ${c.admin} added admin ${b.username}`);
      return ok;
    },
    'remove-admin'(b, c) {
      const a = adminByName(b.username);
      if (!a) return no('No such admin.');
      if (a.username === c.admin) return no('You cannot remove yourself.');
      store.config.admins = store.config.admins.filter((x) => x !== a);
      endAdminSessions(a.username);
      store.saveConfig(); store.log(`admin ${c.admin} removed admin ${a.username}`);
      return ok;
    },
  };

  /** name: the path after /api/. Returns { status?, body }. */
  return async function api(name, body, ctx) {
    const [area, what = ''] = name.split('/');
    if (area === 'agent-enroll') {
      if (!enrollTries(ctx.remote)) return no('Too many tries. Wait ten minutes.', 429);
      const id = String(body.id || '');
      if (!MACHINE.test(id)) return no('bad machine id');
      const code = own(Object.fromEntries(enrollCodes), hashToken(cleanCode(body.code)));
      if (code && code.until >= Date.now()) { enrollCodes.delete(hashToken(cleanCode(body.code))); return { body: { token: enrollMachine(id, body.name, `code from ${code.by}`) } }; }
      if (legacyKey() && sameSecret(body.key, store.config.agentKey) && !own(store.machines, id)) return { body: { token: enrollMachine(id, body.name, 'shared key') } };
      return no('That code is wrong or too old.', 401);
    }
    if (area === 'agent') {
      const id = machineOf(body, ctx.remote);
      if (id) return { body: matches.boxPoll(body, ctx.remote) };
      // an older machine with the shared key: it is enrolled now, and its answer carries its own credential
      const mid = String(body.id || ''), known = MACHINE.test(mid) ? own(store.machines, mid) : null;
      if (legacyKey() && typeof body.key === 'string' && sameSecret(body.key, store.config.agentKey) && MACHINE.test(mid) && (!known || (known.by === 'shared key' && !known.usedToken))) {
        const token = known ? undefined : enrollMachine(mid, body.name, 'shared key');
        return { body: { ...matches.boxPoll(body, ctx.remote), ...(token ? { token } : {}) } };
      }
      return no('This server machine is not enrolled here (or was removed). Enroll it again with a code from the admin page.', 401);
    }
    if (area === 'admin' && !adminAllowed(store.config, ctx.remote)) return no('not found', 404);
    if (area === 'admin' && what === 'state') return { body: { needsAccount: store.config.admins.length === 0, here: ctx.here } };
    if (area === 'admin' && what === 'create-first') {
      // the very first admin account, only while there is none: on the PC the backend runs on, or anywhere with the setup code
      if (store.config.admins.length) return no('There is already an admin account. Sign in.', 409);
      if (!ctx.here) {
        if (!adminTries(ctx.remote)) return no('Too many tries. Wait ten minutes.', 429);
        if (!sameText(cleanCode(body.setup), cleanCode(store.config.setupCode))) return no('That setup code is wrong. The installer showed it at the end.', 403);
      }
      const e = badAdmin(body.username, body.password);
      if (e) return no(e);
      store.config.admins.push({ username: body.username, passwordHash: hashPassword(body.password) });
      keepSetupCode(store.config);
      store.saveConfig(); store.log(`admin account created: ${body.username}`);
      return adminSession(body.username);
    }
    if (area === 'admin' && what === 'login') {
      if (!adminTries(ctx.remote) || (!ctx.here && !adminNameTries(String(body.username || '').toLowerCase()))) return no('Too many tries. Wait ten minutes.', 429);
      const a = adminByName(body.username);
      if (!a || !(await checkPassword(body.password || '', a.passwordHash))) return no('Wrong username or password.', 401);
      return adminSession(a.username);
    }
    if (area === 'admin') {
      const s = own(admins, hashToken(ctx.token));
      if (!s || s.until < Date.now() || !adminByName(s.user)) return no('Sign in again.', 401);
      ctx.admin = s.user;
      return own(admin, what)?.(body, ctx) ?? no('?', 404);
    }
    if (own(anyone, area)) return anyone[area](body, ctx);
    const p = store.session(ctx.token, 'launcher');
    if (!p) return no('Sign in again.', 401);
    if (p.banned && !WHILE_BANNED.has(area)) return no('Your account is banned here.', 403);
    return own(player, area)?.(body, ctx, p) ?? no('?', 404);
  };
}
