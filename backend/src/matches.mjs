// Matchmaking, custom rooms, the machines ("boxes") that run matches, and results.
//
// Solos, duos and ranked all work the same way: enough people search the same thing -> a match is made -> a box with room starts a match
// server for it -> the box says it is ready -> the players' games are told its address -> the match server posts the result -> it closes.
import crypto from 'node:crypto';
import { START_LEVEL } from './store.mjs';

const BOX_GONE_MS = 15000, TICKET_GONE_MS = 10000, ROOM_MS = 2 * 3600000;
export const MAPS = ['quantum-arena', 'quantum-arena-night', 'quantum-arena-night-alt', 'quantum-stadium', 'quantum-stadium-night', 'cargo-ship', 'chronos',
  'container-yard', 'museum', 'museum-day', 'nordic', 'overpass', 'overpass-domination'];
// What the game calls them: LevelIdentifierName in its map lists, and the level class in a custom match's settings.
export const LEVELS = ['Quantum Arena', 'Quantum Arena Night', 'Quantum Arena Night Alt', 'Quantum Stadium', 'Quantum Stadium Night', 'Cargo Ship', 'Chronos',
  'Container Yard', 'Museum Capture', 'Museum Day', 'Nordic Arena Night', 'Overpass', 'Overpass_Domination'];
const CLASSES = ['QuantumArena', 'QuantumArenaNight', 'QuantumArenaNight_AltLayout', 'QuantumStadium', 'QuantumStadiumNight', 'CargoShip', 'Chronos',
  'ContainerYard', 'MuseumArena', 'MuseumArenaDay', 'NordicArena', 'Overpass', 'Overpass_Domination'];
const mapOfClass = (c) => MAPS[CLASSES.indexOf(String(c || '').replace(/^Level_/, '').replace(/_C$/, ''))] || '';

// The game's queue names: Single, RankedSingles, Party2v2...
export const queueOf = (rule) => ({ ranked: /rank/i.test(rule || ''), size: /doub|2v2|duo/i.test(rule || '') ? 2 : 1 });
export const modeName = (m) => m.custom ? 'Custom' : m.priv ? `Party ${m.size === 2 ? 'duos' : 'solos'}` : `${m.ranked ? 'Ranked' : 'Casual'} ${m.size === 2 ? 'duos' : 'solos'}`;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));
// What a server machine may report: checked here, because a machine is not trusted with anything but its own matches.
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$|^[0-9a-fA-F:.]{2,45}$/;
const STATES = new Set(['starting', 'ready', 'playing', 'ended', 'closed']);
const names = (x) => (Array.isArray(x) ? x.slice(0, 16).map((n) => String(n).slice(0, 64)) : []);
export const cleanAddress = (a) => { a = String(a || '').trim(); return a.length <= 100 && HOST.test(a) ? a : ''; };
// The game works out the level it shows from XP, on its own curve. Ours is 1000 XP a level from START_LEVEL: this turns our XP into the XP its curve
// has at the same level (and the same part of the way to the next one), so the game and the launcher show the same level.
const curve = (level) => 60.5 * level * level + 4236 * level - 7856;
export const gameXp = (xp) => { const l = START_LEVEL + Math.floor((xp || 0) / 1000), part = ((xp || 0) % 1000) / 1000; return Math.round(curve(l) + 60 + part * (curve(l + 1) - curve(l) - 120)); };
export const levelOf = (p) => START_LEVEL + Math.floor((p.xp || 0) / 1000);
/** The game's league: 0 = Bronze 3 ... 14 = Diamond 1. A new player (1000) starts in Silver 3. */
export const league = (elo) => clamp(Math.floor((elo - 850) / 50), 0, 14);
/** How far into it: 0 to 100 points (more in Diamond 1, which has no next league). */
export const leaguePoints = (elo) => Math.max(0, Math.round((elo - 850 - league(elo) * 50) * 2));
const loopback = (ip) => /^(127\.|::1$)/.test(ip || '');

export function createMatches(store, rewardTiers, now = Date.now) {
  const { log } = store;
  const tickets = new Map(), matches = new Map(), rooms = new Map(), boxes = new Map();
  let lastMap = '';
  // Room codes: never two rooms with the same one, and a used one is not given out again for the next few thousand rooms. When a room ends, whoever
  // typed its code and did not come is sent nowhere (not to the next room that gets that code).
  const usedCodes = [];
  function newCode() {
    let code; do code = String(crypto.randomInt(1000, 10000)); while (rooms.has(code) || usedCodes.includes(code));
    usedCodes.push(code); if (usedCodes.length > 4000) usedCodes.shift();
    return code;
  }
  function endRoom(code) {
    rooms.delete(code);
    for (const p of Object.values(store.players)) if (p.room === code) p.room = '';
  }
  for (const p of Object.values(store.players)) if (p.room) p.room = ''; // codes from before a restart
  const nameOf = (id) => store.players[id]?.userName || '?';
  const faceOf = (id) => (store.players[id]?.look?.character || '').split('.').pop();
  const low = (id) => nameOf(id).toLowerCase();

  // ---- boxes ----
  const boxUp = (b) => now() - b.lastSeen < BOX_GONE_MS;
  const running = (b) => [...matches.values()].filter((m) => m.box === b.id && m.state !== 'closed').length;
  const freeBox = () => [...boxes.values()].filter((b) => boxUp(b) && !b.paused && !b.problem && running(b) < b.capacity).sort((a, b) => running(a) / a.capacity - running(b) / b.capacity)[0];

  /** A box asks for work every second and says how its matches are doing. */
  function boxPoll(body, remote) {
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { success: false };
    const known = boxes.get(id), name = String(body.name || id).slice(0, 40);
    if (!known) log(`server machine "${name}" connected (${remote}), room for ${clamp(body.capacity, 1, 64)} matches`);
    boxes.set(id, { paused: false, ...known, id, name, capacity: clamp(body.capacity, 1, 64), address: cleanAddress(body.address), problem: String(body.problem || '').slice(0, 300), remote, lastSeen: now() });
    const reported = new Set(), stop = [], cmd = [], start = [];
    for (const r of Array.isArray(body.matches) ? body.matches.slice(0, 128) : []) {
      if (!r || typeof r !== 'object' || typeof r.id !== 'string' || r.id.length > 64) continue;
      const m = matches.get(r.id);
      if (m && m.box === id) { reported.add(m.id); update(m, r); }
      if (!m || m.box !== id || m.state === 'closed') stop.push(r.id);
      else if (m.cmd) { cmd.push({ id: m.id, cmd: m.cmd }); m.cmd = ''; }
    }
    for (const m of matches.values()) {
      if (m.box !== id || m.state === 'closed') continue;
      const roster = m.players.map((p) => ({ name: nameOf(p.userId), team: p.team, userId: p.userId, character: store.players[p.userId]?.look?.character || '', style: store.players[p.userId]?.look?.style || '' }));
      if (reported.has(m.id)) { start.push({ id: m.id, roster }); continue; }
      if (m.sent && now() - m.sent > 10000) { close(m, 'the server machine lost it'); continue; }
      m.sent ||= now();
      start.push({ id: m.id, secret: m.secret, map: m.map, size: m.size, settings: m.settings, roster, custom: m.custom });
    }
    return { success: true, start, stop, cmd };
  }

  function update(m, r) {
    const port = Number(r.port);
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) m.port = port;
    if (!STATES.has(r.state)) return;
    m.joined = new Set(names(r.joined).map((n) => n.toLowerCase()));
    m.left = new Set(names(r.left).map((n) => n.toLowerCase()));
    if (r.state === 'ready' && m.state === 'starting') { m.state = 'ready'; log(`match ${m.id}: server ready after ${Math.round((now() - m.created) / 1000)} s`); }
    if (r.state === 'playing' && ['starting', 'ready'].includes(m.state)) m.state = 'playing';
    if (r.state === 'closed') return close(m, String(r.error || 'the server closed').slice(0, 200));
    // a whole team left while it was running: it gives up
    if (m.state === 'playing' && !m.forfeited && [0, 1].every((t) => m.players.some((p) => p.team === t))) {
      const gone = [0, 1].filter((t) => m.players.filter((p) => p.team === t).every((p) => m.left.has(low(p.userId))));
      if (gone.length === 1) { m.forfeited = true; m.cmd = `forfeit ${gone[0]}`; log(`match ${m.id}: team ${gone[0]} left`); }
    }
  }

  function close(m, why) {
    if (m.state === 'closed') return;
    if (!m.result) log(`match ${m.id} closed: ${why}`);
    m.state = 'closed';
    for (const [code, r] of rooms) if (r.match === m.id) endRoom(code);
    for (const t of tickets.values()) if (t.match === m.id && t.status === 'PLACING') { t.status = 'SEARCHING'; t.match = ''; } // it never started: they search on
    setTimeout(() => matches.delete(m.id), 60000).unref();
  }

  // ---- making matches ----
  function makeMatch(box, { players, ranked = false, size, map = '', settings = {}, custom = false, private: priv = false }) {
    if (!MAPS.includes(map)) { do map = MAPS[crypto.randomInt(MAPS.length)]; while (map === lastMap || (size === 1 && map === 'museum-day')); lastMap = map; }
    const m = { id: crypto.randomUUID(), secret: crypto.randomBytes(18).toString('base64url'), box: box.id, port: 0, players, ranked, size, map, settings, custom, priv, state: 'starting', created: now(), joined: new Set(), left: new Set(), cmd: '' };
    matches.set(m.id, m);
    log(`match ${m.id}: ${modeName(m)} on ${map} (${box.name}): ${[0, 1].map((t) => players.filter((p) => p.team === t).map((p) => nameOf(p.userId)).join(' + ')).join(' vs ')}`);
    return m;
  }

  // ---- parties (made in the launcher): they go into matches together ----
  const parties = new Map(); // id -> { id, leader, members: [userIds], invited: Map(userId -> when) }
  const MAX_PARTY = 4, INVITE_MS = 5 * 60000;
  const partyOf = (userId) => [...parties.values()].find((x) => x.members.includes(userId));
  function leaveParty(userId) {
    const x = partyOf(userId);
    if (!x) return;
    x.members = x.members.filter((u) => u !== userId);
    if (store.players[userId] && roomWith(userId)?.owner !== userId) leaveRoom(store.players[userId]);
    for (const [id, t] of tickets) if (t.userId === userId && t.party) drop(id);
    if (x.members.length <= 1) { parties.delete(x.id); for (const [id, t] of tickets) if (t.party === x.id) t.party = ''; return; }
    if (x.leader === userId) x.leader = x.members[0];
  }
  const party = {
    of: partyOf,
    invite(from, to) {
      if (from === to) return 'That is you.';
      let x = partyOf(from);
      if (x && x.leader !== from) return 'Only the party leader can invite.';
      if (partyOf(to) && partyOf(to) === x) return `${nameOf(to)} is already in your party.`;
      if (x && x.members.length + [...x.invited.keys()].length >= MAX_PARTY) return 'A party has at most 4 players.';
      if (!x) { x = { id: crypto.randomUUID(), leader: from, members: [from], invited: new Map() }; parties.set(x.id, x); }
      x.invited.set(to, now());
      log(`party: ${nameOf(from)} invited ${nameOf(to)}`);
      return '';
    },
    accept(userId, leader) {
      const x = partyOf(leader);
      if (!x || x.leader !== leader || !x.invited.has(userId) || now() - x.invited.get(userId) > INVITE_MS) return 'That invite is gone.';
      if (x.members.length >= MAX_PARTY) return 'That party is full.';
      leaveParty(userId);
      x.invited.delete(userId); x.members.push(userId);
      for (const [id, t] of tickets) if (t.userId === userId) drop(id);
      log(`party: ${nameOf(userId)} joined ${nameOf(leader)}'s party`);
      const room = [...rooms.values()].find((r) => r.owner === leader);   // the leader is in Custom Match: a seat there
      if (room && store.players[userId]) joinRoom(store.players[userId], room.code);
      return '';
    },
    decline(userId, leader) { const x = partyOf(leader); if (x) { x.invited.delete(userId); if (x.members.length <= 1 && !x.invited.size) parties.delete(x.id); } },
    leave: leaveParty,
    kick(leader, userId) { const x = partyOf(leader); if (!x || x.leader !== leader) return 'Only the party leader can do that.'; if (x.members.includes(userId)) leaveParty(userId); else x.invited.delete(userId); return ''; },
    invitesFor: (userId) => [...parties.values()].filter((x) => x.invited.has(userId) && now() - x.invited.get(userId) < INVITE_MS).map((x) => x.leader),
    view(userId) {
      const x = partyOf(userId);
      if (!x) { const mine = [...parties.values()].find((y) => y.leader === userId); return mine ? { leader: nameOf(userId), members: [{ id: userId, name: nameOf(userId), searching: false }], invited: [...mine.invited.keys()].map(nameOf) } : null; }
      const searching = (u) => [...tickets.values()].some((t) => t.userId === u && t.party === x.id);
      return { leader: nameOf(x.leader), members: x.members.map((u) => ({ id: u, face: faceOf(u), name: nameOf(u), searching: searching(u) })), invited: [...x.invited.keys()].filter((u) => now() - x.invited.get(u) < INVITE_MS).map(nameOf) };
    },
  };

  // A whole party searching: its leader's mode decides. Two in 1v1 play each other; four in 2v2 play each other; two in 2v2 are one team.
  function matchParties() {
    for (const x of parties.values()) {
      if (x.members.length < 2) continue;
      const ts = x.members.map((u) => [...tickets.values()].find((t) => t.userId === u && t.party === x.id && t.status === 'SEARCHING'));
      const lead = ts[x.members.indexOf(x.leader)];
      if (!lead || ts.some((t) => !t)) continue;
      for (const t of ts) { t.ranked = lead.ranked; t.size = lead.size; }
      const n = x.members.length;
      if ((lead.size === 1 && n === 2) || (lead.size === 2 && n === 4)) {
        const box = freeBox();
        if (!box) continue;
        const teams = lead.size === 1 ? [0, 1] : [0, 0, 1, 1];
        // a match among friends never changes ratings
        const m = makeMatch(box, { ranked: false, size: lead.size, private: true, players: x.members.map((u, i) => ({ userId: u, team: teams[i] })) });
        for (const t of ts) { t.status = 'PLACING'; t.match = m.id; }
      } else if (!(lead.size === 2 && n === 2)) for (const t of ts) t.status = 'PARTY_WRONG_SIZE';
    }
  }

  // Duos with parties of two: a party is one team; it plays another party or two players on their own.
  function matchDuoParties(ranked) {
    for (;;) {
      const ready = [...parties.values()].filter((x) => x.members.length === 2).map((x) => x.members.map((u) => [...tickets.values()].find((t) => t.userId === u && t.party === x.id && t.status === 'SEARCHING')))
        .filter((ts) => ts.every((t) => t && t.size === 2 && t.ranked === ranked)).sort((a, b) => a[0].created - b[0].created);
      if (!ready.length) return;
      const solos = [...tickets.values()].filter((t) => t.status === 'SEARCHING' && !t.room && !t.party && t.size === 2 && t.ranked === ranked).sort((a, b) => a.created - b.created);
      const other = ready[1] || (solos.length >= 2 ? solos.slice(0, 2) : null);
      const box = other && freeBox();
      if (!box) return;
      const m = makeMatch(box, { ranked, size: 2, players: [...ready[0].map((t) => ({ userId: t.userId, team: 0 })), ...other.map((t) => ({ userId: t.userId, team: 1 }))] });
      for (const t of [...ready[0], ...other]) { t.status = 'PLACING'; t.match = m.id; }
    }
  }

  function matchmake() {
    for (const [id, t] of tickets) if (now() - t.lastPoll > TICKET_GONE_MS) drop(id);
    matchParties();
    for (const ranked of [true, false]) matchDuoParties(ranked);
    for (const ranked of [true, false]) for (const size of [1, 2]) for (;;) {
      const q = [...tickets.values()].filter((t) => t.status === 'SEARCHING' && !t.room && !t.party && t.ranked === ranked && t.size === size).sort((a, b) => a.created - b.created);
      const box = q.length >= size * 2 && freeBox();
      if (!box) break;
      const elo = (t) => store.players[t.userId]?.stats[ranked ? 'rankedElo' : 'casualElo'] ?? 1000;
      // whoever waited longest, against those closest to them in rating; duos: best + weakest against the two in between
      const [first, ...others] = q;
      const picked = [first, ...others.sort((a, b) => Math.abs(elo(a) - elo(first)) - Math.abs(elo(b) - elo(first))).slice(0, size * 2 - 1)].sort((a, b) => elo(b) - elo(a));
      const teams = size === 1 ? [0, 1] : [0, 1, 1, 0];
      const m = makeMatch(box, { ranked, size, players: picked.map((t, i) => ({ userId: t.userId, team: teams[i] })) });
      for (const t of picked) { t.status = 'PLACING'; t.match = m.id; }
    }
  }

  function drop(ticketId) {
    const t = tickets.get(ticketId);
    if (!t) return;
    tickets.delete(ticketId);
    const m = matches.get(t.match);
    if (m && t.status === 'PLACING') close(m, `${nameOf(t.userId)} stopped searching`);
  }

  function startSearch(p, rule) {
    // The game sometimes asks twice in a row: a search for the same mode that already has a match keeps it.
    const q = queueOf(rule);
    for (const [id, t] of tickets) if (t.userId === p.userId && t.match && t.status === 'PLACING' && t.ranked === q.ranked && t.size === q.size && !p.room) { t.lastPoll = now(); return id; }
    for (const [id, t] of tickets) if (t.userId === p.userId) drop(id);
    // in a party: the leader's custom room, if they made one
    const x = partyOf(p.userId), leaderRoom = x && x.leader !== p.userId && [...rooms.values()].find((r) => r.owner === x.leader);
    if (leaderRoom) joinRoom(p, leaderRoom.code);
    // (a room that has not started yet: Play searches as usual, and the room still has their seat)
    const id = crypto.randomUUID(), room = rooms.get(p.room)?.match ? p.room : '';
    tickets.set(id, { userId: p.userId, ...queueOf(rule), status: 'SEARCHING', match: room ? rooms.get(room).match : '', room, party: x && x.members.length > 1 && !room ? x.id : '', created: now(), lastPoll: now() });
    if (room) p.room = '';
    matchmake();
    return id;
  }

  // Where this player reaches a match: the address its box was given; a box on the backend's own PC is wherever the player reached the backend.
  function addressOf(m, ctx) {
    const b = boxes.get(m.box);
    if (!b) return '';
    if (loopback(ctx.remote) && loopback(b.remote)) return '127.0.0.1';
    return b.address || (loopback(b.remote) ? ctx.host : b.remote);
  }
  const goTo = (m, p, ctx, Status) => ({ success: true, Status, PlayerSessionId: `${p.userId}?Name=${p.userName}`, IpAddress: addressOf(m, ctx), Port: m.port,
    GameSessionArn: `arn:aws:gamelift:local::gamesession/fleet-local/${m.id}` });

  function pollSearch(ticketId, p, ctx) {
    const t = tickets.get(ticketId);
    if (!t || !p || t.userId !== p.userId) return { success: true, Status: 'CANCELLED' };
    t.lastPoll = now();
    if (!t.room) matchmake();
    const m = matches.get(t.match); // (for a room: the match it had when they pressed Play)
    if (t.room && (!m || m.state === 'closed' || m.state === 'ended')) { tickets.delete(ticketId); return { success: true, Status: 'CANCELLED' }; }
    if (!m || !['ready', 'playing'].includes(m.state)) return { success: true, Status: t.room ? 'PLACING' : t.status === 'PARTY_WRONG_SIZE' ? 'SEARCHING' : t.status };
    t.status = 'COMPLETED';
    return goTo(m, p, ctx, 'COMPLETED');
  }

  // ---- custom rooms ----
  /** The Custom Match screen's settings, as the box passes them to the match server (-QL<Name>=). */
  function customSettings(d) {
    const out = {};
    const num = (k, v, lo, hi) => { if (v !== null && v !== '' && Number.isFinite(Number(v))) out[k] = clamp(v, lo, hi); };
    const flag = (k, v) => { if (typeof v === 'boolean') out[k] = v ? 1 : 0; };
    num('Clones', d.cloneCount, 1, 3); num('Goal', d.levelGoal, 1, 20); num('Loop', d.loopLength, 5, 60);
    num('Health', d.healthPackMode, 0, 2); num('Healing', d.healingMode, 0, 2); num('Overtime', d.overtimeMode, 0, 2);
    flag('Weapons', d.allowPrimaryWeaponChange); flag('Abilities', d.passiveAbilitiesActive); flag('Rematch', d.isRematchEnabled);
    return out;
  }

  // A room: { code, owner, seats: [{ userId, team }], match ('' until the host presses Start in the game), lobby, ticket, created }. Its players pick
  // their seats in the launcher; Start takes the seats as they are.
  const roomWith = (userId) => [...rooms.values()].find((r) => r.seats.some((s) => s.userId === userId));
  const SEATS = 2, WATCH = 2, WATCHERS = 3; // a team's seats; the "team" of those who only watch, and how many may
  const onTeam = (r, team) => r.seats.filter((s) => s.team === team).length;
  const inMatch = (m, userId) => !!m && (m.state === 'playing' || m.joined.has(low(userId)));

  /** Gives up a seat. The host's leaving before the start ends the room. */
  function leaveRoom(p) {
    p.room = '';
    const r = roomWith(p.userId), m = r && matches.get(r.match);
    if (!r || inMatch(m, p.userId)) return;
    if (r.owner === p.userId) { if (!m) endRoom(r.code); return; }
    r.seats = r.seats.filter((s) => s.userId !== p.userId);
    if (m) m.players = m.players.filter((x) => x.userId !== p.userId);
  }
  /** The host opened the game's Custom Match screen (their launcher sees it), or pressed Create in the launcher. Returns what is wrong, or ''. */
  function openRoom(p) {
    if (roomWith(p.userId)) return '';
    if (partyOf(p.userId) && partyOf(p.userId).leader !== p.userId) return 'The party leader starts custom matches.';
    if ([...matches.values()].some((m) => !['closed', 'ended'].includes(m.state) && m.players.some((x) => x.userId === p.userId))) return 'You are in a match.';
    makeRoom(p);
    return '';
  }
  function makeRoom(p) {
    const r = { code: newCode(), owner: p.userId, seats: [{ userId: p.userId, team: 0 }], match: '', lobby: '', ticket: '', created: now() };
    p.room = '';
    rooms.set(r.code, r);
    log(`custom room ${r.code} by ${p.userName}`);
    const px = partyOf(p.userId);
    if (px && px.leader === p.userId) for (const u of px.members) if (u !== p.userId && store.players[u] && !roomWith(u)) joinRoom(store.players[u], r.code);
    return r;
  }
  function takeSeat(p, team) {
    const r = roomWith(p.userId), m = r && matches.get(r.match), seat = r?.seats.find((s) => s.userId === p.userId);
    if (!seat || ![0, 1, WATCH].includes(team)) return 'You are not in a room.';
    if (seat.team === team) return '';
    if (inMatch(m, p.userId)) return 'You are already in the match.';
    if (m && (team === WATCH || seat.team === WATCH)) return 'The match has started.';
    if (team === WATCH) { if (onTeam(r, WATCH) >= WATCHERS) return 'There are enough spectators.'; seat.team = WATCH; return ''; }
    if (seat.team === WATCH) { const to = [team, 1 - team].find((x) => onTeam(r, x) < SEATS); if (to === undefined) return 'Both teams are full.'; seat.team = to; return ''; }
    // into a full team, or leaving theirs empty (two players: a 1 vs 1 stays one): someone over there changes places with them
    const put = (s, to) => { s.team = to; const x = m?.players.find((y) => y.userId === s.userId); if (x) x.team = to; };
    if (onTeam(r, team) >= (m ? m.size : SEATS) || (onTeam(r, 1 - team) === 1 && onTeam(r, team) > 0)) {
      const other = r.seats.find((s) => s.team === team && !inMatch(m, s.userId));
      if (!other) return 'That team is full.';
      put(other, 1 - team);
    }
    put(seat, team);
    return '';
  }
  /** The leader's Custom Match settings, as their game shows them ("<field> <value>" lines): the others' games show the same. */
  function setRules(p, text) {
    const r = roomWith(p.userId);
    if (!r || r.owner !== p.userId) return 'Only the host sets the rules.';
    const lines = String(text || '').split(/\r?\n/).map((l) => /^([0-9]) ([A-Za-z0-9_.:-]{1,64})$/.exec(l.trim())).filter(Boolean).slice(0, 10);
    r.rules = lines.map((m) => `${m[1]} ${m[2]}`).join('\n');
    return '';
  }
  function kickFromRoom(p, other) {
    const r = roomWith(p.userId);
    if (!r || r.owner !== p.userId || other.userId === p.userId || roomWith(other.userId) !== r) return 'You can remove players from your own room.';
    if (inMatch(matches.get(r.match), other.userId)) return 'They are already in the match.';
    leaveRoom(other);
    return '';
  }
  const roomView = (userId) => {
    const r = roomWith(userId), m = r && matches.get(r.match);
    return r ? { code: r.code, owner: nameOf(r.owner), mine: r.owner === userId, started: !!m, state: m?.state || '', perTeam: m ? m.size : SEATS, rules: r.rules || '',
      seats: r.seats.map((s) => ({ id: s.userId, face: faceOf(s.userId), name: nameOf(s.userId), team: s.team, host: s.userId === r.owner, joined: inMatch(m, s.userId) })) } : null;
  };

  function startCustom(p, body) {
    let r = [...rooms.values()].find((x) => x.owner === p.userId);
    const was = r && matches.get(r.match);
    if (was) {
      if (now() - r.started < 15000 && r.lobby === body.lobbyid && was.state !== 'closed') return r.ticket;
      close(was, 'a new room was made');   // (ends that room)
      r = null;
    }
    if (partyOf(p.userId) && partyOf(p.userId).leader !== p.userId) return '';
    const box = freeBox();
    if (!box) return '';
    if (!r) { leaveRoom(p); r = makeRoom(p); }
    let d = body.matchData;
    try { if (typeof d === 'string') d = JSON.parse(d); } catch { d = null; }
    if (!d || typeof d !== 'object') d = {};
    // the game's own lobby only ever has the host in it: the seats are the launcher's. Two on a team need a 2 vs 2.
    const own = r.seats.find((s) => s.userId === p.userId);
    if (own.team === WATCH) own.team = onTeam(r, 0) <= onTeam(r, 1) ? 0 : 1; // whoever presses Start plays
    const size = Math.max(Number(d.playerCountPerTeam) === 2 ? 2 : 1, onTeam(r, 0), onTeam(r, 1));
    const m = makeMatch(box, { players: r.seats.filter((s) => s.team !== WATCH).map((s) => ({ ...s })), size, map: mapOfClass(d.levelName), settings: customSettings(d), custom: true });
    Object.assign(r, { match: m.id, lobby: body.lobbyid, ticket: crypto.randomUUID(), started: now() });
    for (const s of r.seats) if (s.userId !== p.userId && store.players[s.userId]) store.players[s.userId].room = s.team === WATCH ? '' : r.code;
    log(`custom room ${r.code} started`);
    return r.ticket;
  }

  const roomOf = (ticket) => { const r = [...rooms.values()].find((x) => x.ticket === ticket); return { r, m: r && matches.get(r.match) }; };
  function pollCustom(p, ticket, ctx) {
    if (tickets.has(ticket)) { const r = pollSearch(ticket, p, ctx); return { ...r, Status: { SEARCHING: 'PENDING', PLACING: 'PENDING', COMPLETED: 'FULFILLED' }[r.Status] || r.Status }; }
    const { m } = roomOf(ticket);
    if (!p || !m || m.state === 'closed') return { success: true, Status: 'CANCELLED' };
    return m.state === 'starting' ? { success: true, Status: 'PENDING' } : goTo(m, p, ctx, 'FULFILLED');
  }
  function stopCustom(p, ticket) {
    if (tickets.get(ticket)?.userId === p?.userId) drop(ticket);
    const { r, m } = roomOf(ticket);
    // before anyone is in: back to the room, with the same code and seats
    if (p && m && r.owner === p.userId && m.state !== 'playing' && !m.joined.size) { r.match = ''; close(m, 'cancelled'); }
  }

  /** A seat in a room: for the host's party, and the next Play in their game goes there. Returns what is wrong, or ''. */
  function joinRoom(p, code) {
    code = String(code ?? '').trim();
    const r = rooms.get(code), m = r && matches.get(r.match);
    if (!r || (r.match && (!m || m.state === 'closed' || m.state === 'ended'))) return 'There is no room with that code.';
    if (!r.seats.some((s) => s.userId === p.userId)) {
      const per = m ? m.size : SEATS;
      if (onTeam(r, 0) + onTeam(r, 1) >= per * 2) return 'That room is full.';
      if (roomWith(p.userId)?.match && roomWith(p.userId).owner === p.userId) return 'You are hosting a room.';
      leaveRoom(p);
      const team = onTeam(r, 1) < onTeam(r, 0) || onTeam(r, 0) >= per ? 1 : 0;
      r.seats.push({ userId: p.userId, team });
      if (m && !m.players.some((x) => x.userId === p.userId)) m.players.push({ userId: p.userId, team });
      log(`${p.userName} is in room ${code}`);
    }
    if (r.owner !== p.userId) p.room = code;
    return '';
  }

  // ---- results ----
  // rewardTrack is what the results screen draws its bar from: it shows "previousTierNumber - 1 -> previousTierNumber", counts points from
  // previousTierRequiredPoints, and takes tiers[0] as the tier being worked on and tiers[1] as the one after it (none left: the track is finished).
  // Both the old and the new half of a reply are for the tier the player was on before the match (startPoints).
  function endScreen(p, startPoints = p.battlePoints || 0) {
    const bp = p.battlePoints || 0, done = rewardTiers.filter((t) => t.pointsRequired <= startPoints).length;
    return { xp: gameXp(p.xp), coins: p.coins || 0, accessStatus: 1, scoreEntry: { score: leaguePoints(p.stats.rankedElo), level: league(p.stats.rankedElo) }, awardedItems: [], battlePoints: bp,
      battlePass: { rewardTrackID: 'season1', isPremium: true }, rewardTrack: { currentTierNumber: rewardTiers.filter((t) => t.pointsRequired <= bp).length, previousTierNumber: done + 1, previousTierRequiredPoints: done ? rewardTiers[done - 1].pointsRequired : 0, tiers: rewardTiers.slice(done, done + 2) }, timedRewards: {} };
  }

  /** The match server's server-matchresult. The reply holds every player's end screen. */
  function result(m, body) {
    if (m.result) return m.result;
    const r = body.matchresult || {}, lists = [r.winnerTeam, r.loserTeam].map((l) => (Array.isArray(l) ? l : []));
    const teamOf = (list) => m.players.find((p) => list.some((x) => x.userId === p.userId))?.team ?? -1;
    let win = teamOf(lists[0]);
    if (win < 0 && teamOf(lists[1]) >= 0) win = 1 - teamOf(lists[1]);
    const stat = new Map(lists.flat().map((x) => [x.userId, x])), key = m.ranked ? 'rankedElo' : 'casualElo';
    const avg = [0, 1].map((t) => { const l = m.players.filter((p) => p.team === t); return l.reduce((n, p) => n + (store.players[p.userId]?.stats[key] ?? 1000), 0) / (l.length || 1); });
    const reply = { success: true }, record = [];
    for (const x of m.players) {
      const p = store.players[x.userId];
      if (!p) continue;
      const old = endScreen(p), won = x.team === win, s = stat.get(p.userId) || {}, was = p.stats[key];
      p.xp = (p.xp || 0) + 100 + clamp(s.bonusXP, 0, 2000);
      p.coins = (p.coins || 0) + (won ? 100 : 40);
      p.battlePoints = (p.battlePoints || 0) + (won ? 20 : 10);
      if (!m.custom && !m.priv && win >= 0) {
        const name = (m.ranked ? 'ranked' : 'casual') + (m.size === 2 ? 'Doubles' : 'Single') + (won ? 'Wins' : 'Losses');
        p.stats[name] = (p.stats[name] || 0) + 1;
        p.stats[key] = Math.max(0, Math.round(was + 32 * ((won ? 1 : 0) - 1 / (1 + 10 ** ((avg[1 - x.team] - avg[x.team]) / 400)))));
      }
      p.level = levelOf(p);
      reply[p.userId] = { old, new: endScreen(p, old.battlePoints) };
      record.push({ name: p.userName, team: x.team, won, before: was, after: p.stats[key], damage: clamp(s.damageTotal, 0, 1e6) });
    }
    store.savePlayers();
    store.history.unshift({ id: m.id, at: now(), mode: modeName(m), map: m.map, reason: String(r.endGameReason || ''), players: record });
    store.history.length = Math.min(store.history.length, 500);
    store.saveHistory();
    log(`match ${m.id} over (${r.endGameReason || '?'}): ${record.map((x) => `${x.name} ${x.won ? 'won' : 'lost'} ${x.before}->${x.after}`).join(', ')}`);
    m.result = reply; m.state = 'ended';
    for (const [code, r] of rooms) if (r.match === m.id) endRoom(code);
    return reply;
  }

  function tick() {
    matchmake();
    for (const m of matches.values()) if (m.state !== 'closed' && now() - (boxes.get(m.box)?.lastSeen || 0) > 60000) close(m, 'its server machine went away');
    for (const [code, r] of rooms) {
      const host = store.players[r.owner];
      if (now() - r.created > ROOM_MS || !host || host.banned || (!r.match && now() - Math.max(r.created, host.lastSeen || 0) > 120000)) endRoom(code); // (the host is gone)
    }
  }

  const view = (m) => ({ id: m.id, mode: modeName(m), map: m.map, state: m.state, box: boxes.get(m.box)?.name || '?', port: m.port, created: m.created, room: [...rooms.values()].find((r) => r.match === m.id)?.code || '',
    players: m.players.map((p) => ({ name: nameOf(p.userId), team: p.team, joined: m.joined.has(low(p.userId)), left: m.left.has(low(p.userId)) })) });
  return {
    tickets, matches, rooms, boxes, party, boxPoll, boxUp, running, startSearch, pollSearch, startCustom, pollCustom, stopCustom, joinRoom, leaveRoom, openRoom, takeSeat, setRules, kickFromRoom, roomView, result, close, tick, view,
    stopSearch: (id, p) => { const t = tickets.get(id); if (t && p && t.userId === p.userId) drop(id); },
    cancelSearches: (userId) => { for (const [id, t] of tickets) if (t.userId === userId) drop(id); },
    matchOf: (userId) => [...matches.values()].find((m) => !['closed', 'ended'].includes(m.state) && m.players.some((p) => p.userId === userId)),
    matchServer: (id, secret) => { const m = matches.get(id); return m && secret && m.secret === secret ? m : null; },
  };
}
