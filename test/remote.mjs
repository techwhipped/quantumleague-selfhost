// Plays a real match against a community on another machine (for example a Linux server): two hidden copies of the game on this PC,
// signed up on that backend, search Casual 1v1; the match runs on that community's server machine; the admin ends it; results checked.
// usage: node test/remote.mjs http://ADDRESS:8090 ADMIN-USER ADMIN-PASSWORD [queue=1]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [base, adminUser, adminPass, queue = '1'] = process.argv.slice(2);
if (!base || !adminPass) { console.log('usage: node test/remote.mjs http://ADDRESS:8090 ADMIN-USER ADMIN-PASSWORD [queue]'); process.exit(2); }
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), out = path.join(root, 'client', 'out');
const game = 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\TimeWatch\\TimeWatch\\Binaries\\Win64\\TimeWatch-Win64-Shipping.exe';
const play = path.join(process.env.ProgramData, 'QuantumLeague-SelfHost', 'remote-test');
const sleep = (ms) => new Promise((d) => setTimeout(d, ms));
const post = async (p, body = {}, token = '') => (await fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: token ? { Authorization: `Bearer ${token}` } : {} })).json();
const kill = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ } };
const pids = [], t0 = Date.now(), at = () => `${Math.round((Date.now() - t0) / 1000)} s`;

async function player(name) {
  const r = await post('/api/register', { name });
  if (!r.token) throw new Error(`register ${name}: ${r.error}`);
  const { session } = await post('/api/session', {}, r.token);
  const dir = path.join(play, name), ini = path.join(dir, 'Saved', 'Config', 'WindowsNoEditor');
  fs.mkdirSync(ini, { recursive: true }); fs.rmSync(path.join(dir, 'Saved', 'Logs'), { recursive: true, force: true });
  fs.writeFileSync(path.join(ini, 'Engine.ini'), '[OnlineSubsystem]\r\nDefaultPlatformService=Null\r\n\r\n[OnlineSubsystemSteam]\r\nbEnabled=false\r\n\r\n[SystemSettings]\r\nSkipCharSelection=1\r\ns.MasterVolume=0\r\ns.MusicVolume=0\r\n');
  const pid = Number(execFileSync(path.join(out, 'QLStart.exe'), [path.join(out, 'QLClient.dll'), game, `-UserDir=${dir}`, `-BackendURL=${base}/p/${session}`, `-QLUser=${name}`, '-QLPass=x', `-QLLog=${dir}`,
    `-AUTH_LOGIN=${name}`, '-AUTH_PASSWORD=ql', '-AUTH_TYPE=null', `-port=${7750 + pids.length}`, '-NoSteam', '-NoEAC', '-testing', '-skipfirstuserexperiencesteps=1', '-skiptutorialsontesting=1',
    '-windowed', '-ResX=640', '-ResY=360', '-WinX=-20000', '-WinY=-20000', '-nosplash', '-unattended', '-QLHidden', `-QLAutoPlay=${queue}`], { encoding: 'utf8', windowsHide: true }).trim());
  pids.push(pid);
  return { name, token: r.token, log: () => { try { return fs.readFileSync(path.join(dir, 'Saved', 'Logs', 'TimeWatch.log'), 'latin1'); } catch { return ''; } } };
}

let ok = false;
try {
  const info = await (await fetch(base + '/ql.json')).json();
  console.log(`community "${info.name}" at ${base}`);
  const admin = (await post('/api/admin/login', { username: adminUser, password: adminPass })).token;
  if (!admin) throw new Error('admin sign-in failed');
  const view = () => post('/api/admin/overview', {}, admin);
  const box = (await view()).boxes.find((b) => b.up);
  console.log(`server machine: ${box ? `${box.name} (${box.address}), ${box.running}/${box.capacity}` : 'NONE UP'}`);
  const tag = Date.now().toString(36).slice(-4);
  const ps = [await player(`remA_${tag}`)]; await sleep(1500); ps.push(await player(`remB_${tag}`));
  let seen = '', ended = 0, before = (await view()).history.length, result = null;
  while (Date.now() - t0 < 300000 && !result) {
    await sleep(1000);
    const v = await view(), m = v.matches.find((x) => x.players.some((p) => p.name.startsWith('rem') && p.name.endsWith(tag)));
    if (m && m.state !== seen) console.log(`${at()}: ${seen = m.state} - ${m.mode} on ${m.map}, ${m.box} :${m.port}, ${m.players.map((p) => `${p.name}${p.joined ? ' (in)' : ''}`).join(' vs ')}`);
    if (m?.state === 'playing' && !ended) { ended = Date.now(); await sleep(20000); await post('/api/admin/end-match', { id: m.id, winner: 1 }, admin); console.log(`${at()}: admin ends it, team 2 wins`); }
    if (v.history.length > before) result = v.history[0];
    for (const p of ps) { const l = p.log(); if (l.includes('Critical error')) throw new Error(`${p.name}'s game crashed`); }
  }
  if (!result) throw new Error(`no result (last state: ${seen || 'no match'})`);
  for (let i = 0; i < 40 && !ps.every((p) => p.log().includes('MatchResultsScreen pushed')); i++) await sleep(1000);
  console.log(`${at()}: result ${result.reason}: ${result.players.map((p) => `${p.name} ${p.won ? 'WON' : 'lost'} ${p.before}->${p.after}`).join(', ')}`);
  console.log(`results screen: ${ps.map((p) => (p.log().includes('MatchResultsScreen pushed') ? 'yes' : 'no')).join(', ')}`);
  for (const p of ps) { const j = /Join succeeded|LoadMap: ([0-9.]+:\d+)/.exec(p.log()); console.log(`${p.name}: joined ${(p.log().match(/LoadMap: ([0-9.]+):(\d+)/) || [])[0] ? 'the remote server' : '?'}`); }
  ok = true;
} catch (e) { console.log('FAILED:', e.message); }
finally { for (const p of pids) kill(p); }
process.exit(ok ? 0 : 1);
