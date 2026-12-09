// Plays real matches with hidden copies of the game on this PC, on their own backend and server machine (ports 8099 / 17900).
// usage: node test/e2e.mjs [casual1 casual2 ranked1 ranked2 forfeit leave]   leave: waits for the results countdown to send everyone to the menu
// QL_E2E_SHOW=x,y: the first player's window is shown there.     -nullrhi copies: about 1.5 GB of memory each
// QL_E2E_GAME: the game's exe (default: Steam's).   QL_E2E_URL=https://...: the games, the server machine and this test reach the backend there
// (a tunnel in front of it); the backend then takes plain HTTP from this PC only, and believes the tunnel on this PC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../backend/src/store.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), out = path.join(root, 'client', 'out');
const viaUrl = process.env.QL_E2E_URL || '', base = viaUrl || 'http://127.0.0.1:8099';
const game = process.env.QL_E2E_GAME || 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\TimeWatch\\TimeWatch\\Binaries\\Win64\\TimeWatch-Win64-Shipping.exe';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-e2e-')), play = path.join(process.env.ProgramData, 'QuantumLeague-SelfHost', 'e2e');
fs.mkdirSync(path.join(tmp, 'b')); fs.mkdirSync(path.join(tmp, 'a'));
fs.writeFileSync(path.join(tmp, 'b', 'config.json'), JSON.stringify({ name: 'E2E', admins: [{ username: 'e2e', passwordHash: hashPassword('admin-pass-1') }], agentKey: 'e2e', port: 8099, signupsPerHour: 100,
  ...(viaUrl ? { remoteHttp: 'deny', trustedProxies: ['127.0.0.1', '::1'] } : {}) }));
fs.writeFileSync(path.join(tmp, 'a', 'agent.json'), JSON.stringify({ backend: base, key: 'e2e', ...(viaUrl ? { address: '127.0.0.1' } : {}), firstPort: 17900, capacity: 2, game, profiles: path.join(play, 'servers') }));
const kids = [], pids = [];
const start = (file, env) => { const p = spawn(process.execPath, [path.join(root, file)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); for (const s of [p.stdout, p.stderr]) s.on('data', (d) => process.stdout.write(String(d).replace(/^/gm, '   ').trimEnd() + '\n')); kids.push(p); };
const sleep = (ms) => new Promise((d) => setTimeout(d, ms));
const post = async (p, body = {}, token = '') => (await fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: token ? { Authorization: `Bearer ${token}` } : {} })).json();
const kill = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ } };

async function player(name, queue) {
  const { token } = await post('/api/register', { name }), { session } = await post('/api/session', {}, token);
  const dir = path.join(play, name), ini = path.join(dir, 'Saved', 'Config', 'WindowsNoEditor');
  fs.mkdirSync(ini, { recursive: true }); fs.rmSync(path.join(dir, 'Saved', 'Logs'), { recursive: true, force: true });
  fs.writeFileSync(path.join(ini, 'Engine.ini'), '[OnlineSubsystem]\r\nDefaultPlatformService=Null\r\n\r\n[OnlineSubsystemSteam]\r\nbEnabled=false\r\n\r\n[SystemSettings]\r\nSkipCharSelection=' + 1 + '\r\ns.MasterVolume=0\r\ns.MusicVolume=0\r\n');
  // each test player picks a different character
  const ch = ['toure', 'violet', 'jackie', 'hel'][pids.length % 4];
  await post('/api/look', { character: `timewatch.items.char.${ch}` }, token);
  fs.writeFileSync(path.join(ini, 'Game.ini'), `[/Script/TimeWatch.TWPlayerPreferences]\r\nActiveCharacterSKU=timewatch.items.char.${ch}\r\n`);
  const pid = Number(execFileSync(path.join(out, 'QLStart.exe'), [path.join(out, 'QLClient.dll'), game, `-UserDir=${dir}`, `-BackendURL=${base}/p/${session}`, `-QLUser=${name}`, '-QLPass=x', `-QLLog=${dir}`, `-AUTH_LOGIN=${name}`, '-AUTH_PASSWORD=ql',
    '-AUTH_TYPE=null', `-port=${7700 + pids.length}`, '-NoSteam', '-NoEAC', '-testing', '-skipfirstuserexperiencesteps=1', '-skiptutorialsontesting=1', '-windowed', ...(process.env.QL_E2E_SHOW && !pids.length ? ['-ResX=1280', '-ResY=720', ...process.env.QL_E2E_SHOW.split(',').map((v, i) => `-Win${'XY'[i]}=${v}`)] : ['-ResX=640', '-ResY=360', '-WinX=-20000', '-WinY=-20000', '-QLHidden']), '-nosplash', '-unattended', `-QLAutoPlay=${queue}`], { encoding: 'utf8', windowsHide: true }).trim());
  pids.push(pid);
  return { name, token, pid, log: () => { try { return fs.readFileSync(path.join(dir, 'Saved', 'Logs', 'TimeWatch.log'), 'latin1'); } catch { return ''; } } };
}

const MODES = { casual1: [2, 1], casual2: [4, 2], ranked1: [2, 4], ranked2: [4, 5], party2: [4, 3], forfeit: [2, 1], leave: [2, 1] };
let bad = 0;
async function one(mode) {
  const [n, queue] = MODES[mode], ps = [], t0 = Date.now();
  for (let i = 0; i < n; i++) { ps.push(await player(`${mode}_${i + 1}`, queue)); await sleep(1500); }
  const admin = (await post('/api/admin/login', { username: 'e2e', password: 'admin-pass-1' })).token, view = () => post('/api/admin/overview', {}, admin);
  let m, seen = '', done = null, ended = 0, before = (await view()).history.length;
  while (Date.now() - t0 < 150000 && !done) {
    await sleep(1000);
    const v = await view(); m = v.matches.find((x) => x.players.some((p) => p.name.startsWith(mode)));
    if (m && m.state !== seen) console.log(`${mode}: ${seen = m.state} ${Math.round((Date.now() - t0) / 1000)} s, ${m.mode} on ${m.map}: ${m.players.map((p) => `${p.name}/${p.team}${p.joined ? '+' : ''}`).join(' ')}`);
    if (m?.state === 'playing' && !ended) {
      ended = Date.now(); await sleep(22000);
      if (mode === 'forfeit') { kill(ps[0].pid); console.log(`${mode}: ${ps[0].name} quits`); } else await post('/api/admin/end-match', { id: m.id, winner: 1 }, admin);
    }
    if (v.history.length > before) done = v.history[0];
    if (ps.some((p, i) => p.log().includes('Critical error') && !(mode === 'forfeit' && i === 0))) { console.log(`${mode}: a player's game crashed`); break; }
  }
  if (done) {
    for (let i = 0; i < 45; i++) { if (ps.every((p, j) => p.log().includes('MatchResultsScreen pushed') || (mode === 'forfeit' && j === 0))) break; await sleep(1000); }
    const me = await post('/api/me', {}, ps[1].token);
    console.log(`${mode}: ${done.mode} ${done.reason}: ${done.players.map((p) => `${p.name} team ${p.team} ${p.won ? 'WON' : 'lost'} ${p.before}->${p.after}`).join(', ')}`);
    console.log(`${mode}: results screen: ${ps.map((p) => (p.log().includes('MatchResultsScreen pushed') ? 'yes' : 'no')).join(' ')}; stats ${JSON.stringify(me.stats)}`);
    if (mode === 'leave') {
      const home = (p) => /MatchResultsScreen pushed[\s\S]*LoadMap: \/Game\/MainMenu/.test(p.log());
      for (let i = 0; i < 80 && !ps.every(home); i++) await sleep(1000);
      if (!ps.every(home)) bad++;
      console.log(`${mode}: back at the menu by themselves: ${ps.map((p) => (home(p) ? 'yes' : 'NO')).join(' ')}`);
      await sleep(15000);
    }
  } else { bad++; console.log(`${mode}: FAILED (last state ${seen || 'no match'})`); }
  for (const p of ps) kill(p.pid);
  for (let i = 0; i < 100 && (await view()).matches.length; i++) await sleep(1000);
  console.log(`${mode}: server closed`);
}

try {
  start('backend/server.mjs', { QL_DATA: path.join(tmp, 'b') }); await sleep(1500);
  start('agent/agent.mjs', { QL_AGENT_DATA: path.join(tmp, 'a') }); await sleep(2500);
  for (const mode of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MODES)) await one(mode);
} finally {
  for (const p of pids) kill(p);
  try { for (const p of JSON.parse(fs.readFileSync(path.join(tmp, 'a', 'pids.json')))) kill(p); } catch { /* none */ }
  for (const k of kids) k.kill();
}
process.exit(bad ? 1 : 0);
