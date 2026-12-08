// Quantum League Self-Host: the server machine. Starts a match server (a copy of the game with no player, no screen and no sound) for every
// match the backend makes, watches it and closes it. Usage: node agent.mjs    Settings: data/agent.json (see DEFAULTS)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MAPS, newLog, readLines } from './match-log.mjs';
import { createPlatform, defaults, gamePath, isWindows } from './platform.mjs';
import { isPrivate } from '../backend/src/security.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.QL_AGENT_DATA || path.join(here, 'data');
const FILE = path.join(DATA, 'agent.json');
fs.mkdirSync(DATA, { recursive: true });
const DEFAULTS = {
  backend: 'http://127.0.0.1:8090', // the backend's address
  token: '',                        // this machine's own credential (made when it enrolls; keep it private)
  code: '',                         // a one-time enrollment code from the admin page (used once, then removed)
  key: '',                          // the old shared key (still accepted by communities that have not switched it off)
  allowHttp: false,                 // plain http:// to a backend on another network (not this PC, not a home or VPN network): unsafe, off
  id: crypto.randomUUID(), name: os.hostname(),
  address: '',                      // what players connect to; empty = where they reach the backend (same PC), or the address this machine calls from
  bind: '127.0.0.1',                // 127.0.0.1 = this PC only; 0.0.0.0 = open to others
  firstPort: 17800,                 // UDP; one per match, counting up
  capacity: Math.max(1, Math.min(8, Math.floor(os.totalmem() / 2 ** 30 / 2.5) - 1)), // matches at the same time, about 2 GB each
  ...defaults(),                    // game: the game's exe; profiles: where match servers keep their files; Linux: wine, winePrefix, display
};
const old = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8').replace(/^\uFEFF/, '')) : null;
// a machine set up before this setting existed keeps working over plain HTTP (with a warning) until its owner decides
const cfg = { ...DEFAULTS, ...(old && !('allowHttp' in old) ? { allowHttp: 'legacy' } : {}), ...(old || {}) };
const saveCfg = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(cfg, null, 1), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); try { fs.chmodSync(FILE, 0o600); } catch { /* */ } };
saveCfg();
// Where the credential goes: https, this PC, or a home/VPN network. Plain http to anywhere else only with allowHttp.
function transportProblem() {
  let u;
  try { u = new URL(cfg.backend); } catch { return `"backend" in ${FILE} is not an address`; }
  if (u.protocol === 'https:') return '';
  if (u.protocol !== 'http:') return `"backend" must start with https:// or http://`;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || isPrivate(host)) return '';
  if (cfg.allowHttp === true) return '';
  if (cfg.allowHttp === 'legacy') { log(`Warning: ${cfg.backend} is plain HTTP over the internet: this machine's credential can be read on the way. Use the community's https:// address.`); return ''; }
  return `${cfg.backend} is plain HTTP over the internet. Use the community's https:// address (or set "allowHttp": true in ${FILE} if you accept the risk).`;
}

const bin = (f) => [path.join(here, '..', 'client', 'out', f), path.join(here, '..', 'client', f)].find((p) => fs.existsSync(p)) || f;
const log = (t) => { const line = `[${new Date().toISOString()}] ${t}`; console.log(line); try { fs.appendFileSync(path.join(DATA, 'agent.log'), line + '\n'); } catch { /* */ } };
const running = new Map(); // match id -> server
const PIDS = path.join(DATA, 'pids.json');
const savePids = () => fs.writeFileSync(PIDS, JSON.stringify([...running.values()].map((s) => s.pid).filter(Boolean)));
const platform = createPlatform(cfg, log);

// Match servers of an agent that was closed keep running: close those first (only processes that are the game's).
async function closeLeftovers() {
  let old = [];
  try { old = JSON.parse(fs.readFileSync(PIDS, 'utf8')); } catch { return; }
  for (const pid of old) {
    if (await platform.isMatchServer(pid)) { await platform.stop(pid); log(`closed a match server left over from before (${pid})`); }
  }
}

function writeRoster(s) {
  // name team account [character style]: the match server's mod gives each player their team, account and the character they picked
  const sku = (x) => (/^timewatch\.items\.[a-z]+\.[a-z0-9_.]+$/i.test(x || '') ? x : '');
  const text = s.roster.map((p) => `${p.name} ${p.team} ${p.userId} ${sku(p.character)} ${sku(p.style)}`.trim()).join('\n') + '\n';
  if (text === s.rosterText) return;
  s.rosterText = text;
  const f = path.join(s.dir, 'players.txt');
  fs.writeFileSync(f + '.tmp', text); fs.renameSync(f + '.tmp', f);
}

// The log of the match that used this slot before: the last 10 are kept in data/match-logs.
function keepLog(file) {
  try {
    if (!fs.existsSync(file)) return;
    const dir = path.join(DATA, 'match-logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(file, path.join(dir, fs.statSync(file).mtime.toISOString().slice(0, 19).replace(/:/g, '-') + '.log'));
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.log')).sort().slice(0, -10)) fs.rmSync(path.join(dir, f), { force: true });
  } catch (e) { log(`the last match's log was not kept: ${e.message}`); }
}

async function startMatch(m) {
  let slot = 0;
  while ([...running.values()].some((s) => s.slot === slot)) slot++;
  const dir = path.join(cfg.profiles, String(slot)), ini = path.join(dir, 'Saved', 'Config', 'WindowsNoEditor'), logs = path.join(dir, 'Saved', 'Logs');
  const s = { id: m.id, slot, dir, port: cfg.firstPort + slot, pid: 0, size: m.size, custom: m.custom, roster: m.roster, state: 'starting', since: Date.now(), error: '', log: newLog() };
  running.set(m.id, s);
  try {
    fs.mkdirSync(ini, { recursive: true });
    keepLog(path.join(logs, 'TimeWatch.log'));
    fs.rmSync(logs, { recursive: true, force: true });
    for (const f of ['cmd.txt', 'QLClient.log']) fs.rmSync(path.join(dir, f), { force: true });
    fs.writeFileSync(path.join(ini, 'Engine.ini'), ['[OnlineSubsystem]', 'DefaultPlatformService=Null', '', '[OnlineSubsystemSteam]', 'bEnabled=false', '', '[SystemSettings]', 'SkipCharSelection=1', // the pick comes from the player's launcher (players.txt), not from that screen
      '', '[/Script/EngineSettings.GameMapsSettings]', `GameDefaultMap=${MAPS[m.map]}`, 'LocalMapOptions=?listen', ''].join('\r\n'));
    writeRoster(s);
    const settings = Object.entries(m.settings || {}).filter(([k, v]) => /^[A-Za-z]+$/.test(k) && Number.isFinite(v)).map(([k, v]) => `-QL${k}=${v}`);
    s.pid = await platform.start(bin('QLStart.exe'), bin('QLClient.dll'), [`-UserDir=${gamePath(dir)}`, `-BackendURL=${cfg.backend}/m/${m.id}.${m.secret}`, '-QLUser=Server', '-QLPass=x', `-QLLog=${gamePath(dir)}`,
      `-AUTH_LOGIN=QLServer${slot}`, '-AUTH_PASSWORD=ql', '-AUTH_TYPE=null', `-port=${s.port}`, ...(cfg.bind === '0.0.0.0' ? [] : [`-MULTIHOME=${cfg.bind}`]), '-NoSteam', '-NoEAC', '-testing',
      '-skipfirstuserexperiencesteps=1', '-skiptutorialsontesting=1', '-windowed', '-ResX=640', '-ResY=360', '-WinX=-20000', '-WinY=-20000', '-nosplash', '-QLHidden', '-QLServer', '-nullrhi', '-nosound', '-unattended', `-QLTeam=${m.size}`, ...settings], dir);
    savePids();
    log(`match ${m.id}: ${m.map} on port ${s.port} (process ${s.pid})`);
  } catch (x) { s.error = x.message; s.state = 'closed'; log(`match ${m.id} did not start: ${x.message}`); startFailed(x.message); }
  if (s.stopping) await stopMatch(s, 'stopped while starting');
}

async function stopMatch(s, why) {
  s.stopping = true;
  if (!s.pid && s.state === 'starting') return; // startMatch closes it once it knows the process
  if (s.pid) { await platform.stop(s.pid); log(`match ${s.id}: closed (${why})`); }
  s.pid = 0; s.state = 'closed'; s.error ||= why;
  savePids();
}

// Match servers that close before they are ready, several in a row: something is wrong with this machine. It says so on the admin page and tries again
// after a minute, instead of taking every match and losing it.
let failed = 0, pausedUntil = 0, trouble = '';
function startFailed(why) {
  if (++failed < 3) return;
  pausedUntil = Date.now() + 60000;
  trouble = `Match servers close as soon as they start (${why}). Look at agent/data/agent.log and the game copy on that machine.`;
  log(trouble);
}
function problem() {
  const m = platform.missing();
  if (m) { if (m !== trouble) log(trouble = m); return m; }
  return Date.now() < pausedUntil ? trouble : '';
}

function watch(s) {
  if (s.state === 'closed' || !s.pid) return;
  const L = s.log, now = Date.now();
  readLines(L, path.join(s.dir, 'Saved', 'Logs', 'TimeWatch.log'));
  if (L.crashed) { if (s.state === 'starting') startFailed('it crashed'); return stopMatch(s, 'the match server crashed'); }
  if (!platform.alive(s.pid)) { if (s.state === 'starting') startFailed('it closed by itself'); log(`match ${s.id}: the match server closed by itself (${s.state})`); s.pid = 0; s.state = 'closed'; s.error = 'the match server closed'; return savePids(); }
  if (s.state === 'starting' && L.loadedAt && now - L.loadedAt > 3000) { failed = 0; s.state = 'ready'; s.since = now; }
  if (s.state === 'ready' && L.started) { s.state = 'playing'; s.since = now; }
  if (L.ended && s.state !== 'ended') { s.state = 'ended'; s.since = now; }
  const here = [...L.joined].filter((n) => !L.left.has(n)).length;
  if (here) s.emptySince = 0; else s.emptySince ||= now;
  const age = now - s.since, empty = here ? 0 : now - s.emptySince;
  if (s.state === 'starting' && age > 90000) { startFailed('it did not start in 90 s'); return stopMatch(s, 'it did not start in 90 s'); }
  if (s.state === 'ready' && L.joined.size && empty > (s.custom ? 60000 : 10000)) return stopMatch(s, 'everybody left before it started');
  if (s.state === 'ready' && !s.custom && age > 120000) return stopMatch(s, 'not everyone came in 2 minutes');
  if (s.state === 'ready' && s.custom && age > 1800000) return stopMatch(s, 'nobody came in 30 minutes');
  if (s.state === 'playing' && (empty > 10000 || age > 3600000)) return stopMatch(s, 'everybody left');
  // the results screen counts down 60 s; the part of the game that then sends everyone to the menu is not in players' copies
  if (s.state === 'ended' && here && age > 60000 && !s.sentOut) { s.sentOut = true; fs.writeFileSync(path.join(s.dir, 'cmd.txt'), 'leave 0'); }
  if (s.state === 'ended' && ((empty > 3000 && age > 5000) || age > 90000)) return stopMatch(s, 'match over');
}

let connected = null;
const send = (what, body) => fetch(`${cfg.backend}/api/${what}`, { method: 'POST', body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000) });
// The first start with a code (or the old shared key): this machine gets its own credential and keeps it in agent.json.
async function enroll() {
  if (cfg.token || !(cfg.code || cfg.key)) return;
  try {
    const res = await send('agent-enroll', { id: cfg.id, name: cfg.name, ...(cfg.code ? { code: cfg.code } : { key: cfg.key }) }), r = await res.json();
    if (!res.ok || !r.token) throw new Error(r.error || `answer ${res.status}`);
    cfg.token = r.token; cfg.code = ''; cfg.key = ''; saveCfg(); log('enrolled: this machine has its own credential now');
  } catch (e) { log(`enrolling failed: ${e.cause?.code || e.message}`); }
}
async function poll() {
  for (const s of running.values()) watch(s);
  const matches = [...running.values()].map((s) => ({ id: s.id, state: s.state, port: s.port, joined: [...s.log.joined], left: [...s.log.left], error: s.error }));
  let r;
  try {
    if (!cfg.token) await enroll();
    const res = await send('agent', { ...(cfg.token ? { token: cfg.token } : { key: cfg.key }), id: cfg.id, name: cfg.name, address: cfg.address, capacity: cfg.capacity, problem: problem(), matches });
    r = await res.json();
    if (res.status === 401 && cfg.token) throw new Error('this machine was removed on the admin page, or belongs to another community: enroll it again with a new code ("code" in agent.json)');
    if (!res.ok || !r.success) throw new Error(r.error || `answer ${res.status}`);
    if (r.token && !cfg.token) { cfg.token = r.token; cfg.key = ''; saveCfg(); log('this machine has its own credential now (the shared key is no longer needed)'); }
    if (connected !== true) log(`connected to ${cfg.backend}, room for ${cfg.capacity} matches`);
    connected = true;
  } catch (e) { if (connected !== false) log(`no backend at ${cfg.backend}: ${e.cause?.code || e.message}`); connected = false; return; }
  for (const id of r.stop) { const s = running.get(id); if (!s) continue; if (s.state === 'closed') running.delete(id); else await stopMatch(s, 'the backend closed it'); }
  for (const { id, cmd } of r.cmd) { const s = running.get(id); if (s) { fs.writeFileSync(path.join(s.dir, 'cmd.txt'), cmd); log(`match ${id}: ${cmd}`); } }
  for (const m of r.start) {
    const s = running.get(m.id);
    if (s) { s.roster = m.roster; if (s.state !== 'closed') writeRoster(s); }
    else if (MAPS[m.map] && m.secret && running.size < cfg.capacity + 1) startMatch(m);
  }
}

{ const p = transportProblem(); if (p) { log(p); process.exit(1); } }
if (cfg.code) await enroll();
if (!cfg.game || !fs.existsSync(cfg.game)) { log(`The game is not at "${cfg.game}" - set "game" in ${FILE} (TimeWatch-Win64-Shipping.exe)`); process.exit(1); }
if (/\s/.test(cfg.profiles)) { log(`"profiles" in ${FILE} must be a folder without spaces in its path`); process.exit(1); }
await closeLeftovers();
try { await platform.prepare(); } catch (e) { log(e.message); process.exit(1); }
log(`server machine "${cfg.name}" on ${isWindows ? 'Windows' : 'Linux (Wine)'}: ${cfg.game}`);
let ending = false;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, async () => { if (ending) return; ending = true; for (const s of running.values()) await stopMatch(s, 'the agent is closing'); platform.close(); process.exit(0); });
for (;;) { if (!ending) await poll().catch((e) => log(e.stack)); await new Promise((d) => setTimeout(d, 1000)); }
