// Starting and stopping match servers on Windows (directly) and on Linux (the Windows game under Wine, on a hidden virtual display).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

export const isWindows = process.platform === 'win32';
const run = (exe, args, env) => new Promise((done) => execFile(exe, args, { windowsHide: true, env: env ? { ...process.env, ...env } : undefined, timeout: 60000 }, (e, out, err) => done({ e, out: String(out || ''), err: String(err || '') })));
const sleep = (ms) => new Promise((d) => setTimeout(d, ms));

export function defaults() {
  if (isWindows) return {
    game: 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\TimeWatch\\TimeWatch\\Binaries\\Win64\\TimeWatch-Win64-Shipping.exe',
    profiles: path.join(process.env.ProgramData || 'C:\\ProgramData', 'QuantumLeague-SelfHost', 'servers'), // no spaces: the game cannot take them
  };
  const home = path.join(os.homedir(), '.local', 'share', 'ql-selfhost');
  return { game: '', profiles: path.join(home, 'servers'), wine: 'wine', winePrefix: path.join(home, 'wine'), display: '' };
}

/** The path as the game sees it: unchanged on Windows; Z:\... under Wine. */
export const gamePath = (p) => (isWindows ? p : 'Z:' + path.resolve(p).replace(/\//g, '\\'));

export function createPlatform(cfg, log) {
  // ---- Linux: one virtual display for every match server (the game makes a window even with no graphics) ----
  let xvfb = null;
  async function display() {
    if (isWindows) return {};
    if (cfg.display) return { DISPLAY: cfg.display };
    if (!xvfb || xvfb.exitCode !== null) {
      xvfb = spawn('Xvfb', [':91', '-screen', '0', '1024x768x24', '-nolisten', 'tcp'], { stdio: 'ignore', detached: false });
      xvfb.on('error', (e) => log(`Xvfb could not start (${e.message}): install the xvfb package`));
      await sleep(1500);
    }
    return { DISPLAY: ':91' };
  }
  const wineEnv = async () => ({ ...(await display()), WINEPREFIX: cfg.winePrefix, WINEDEBUG: '-all', WINEDLLOVERRIDES: 'mscoree,mshtml=' });

  // Linux: the process of the game under Wine whose command line has this match's own folder in it
  function findLinuxPid(dir) {
    const want = gamePath(dir).toLowerCase();
    for (const p of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(p)) continue;
      try {
        const cmd = fs.readFileSync(`/proc/${p}/cmdline`, 'latin1').replace(/\0/g, ' ').toLowerCase();
        if (cmd.includes('timewatch-win64-shipping') && cmd.includes(want) && !cmd.includes('qlstart')) return Number(p);   // not the launcher, which names the game too
      } catch { /* gone */ }
    }
    return 0;
  }
  const isGame = (pid) => {
    if (isWindows) return null;
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'latin1').toLowerCase().includes('timewatch-win64-shipping'); } catch { return false; }
  };

  return {
    /** Starts the game with the mod; returns the process id (a Linux pid under Wine). */
    async start(launcher, dll, args, dir) {
      if (isWindows) {
        const { e, out, err } = await run(launcher, [dll, cfg.game, ...args]);
        const pid = Number(out.trim());
        if (e || !pid) throw new Error((err || e?.message || 'no process').trim().split('\n').pop());
        return pid;
      }
      // Wine keeps the launcher's output open while the game runs: start it and let go, then find the game's own process
      const env = { ...process.env, ...(await wineEnv()) };
      const child = spawn(cfg.wine, [launcher, gamePath(dll), gamePath(cfg.game), ...args], { env, stdio: 'ignore', detached: true });
      let failed = '';
      child.on('error', (e) => { failed = e.message; });
      child.unref();
      for (let i = 0; i < 120 && !failed; i++) { const pid = findLinuxPid(dir); if (pid) return pid; await sleep(250); }
      if (failed) throw new Error(`Wine could not run: ${failed}`);
      throw new Error('the game did not start under Wine');
    },
    async stop(pid) {
      if (isWindows) { await run('taskkill', ['/PID', String(pid), '/F']); return; }
      try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    },
    alive(pid) { try { process.kill(pid, 0); return isWindows ? true : isGame(pid); } catch (e) { return e.code === 'EPERM'; } },
    /** Is this process id still one of our match servers (after a restart of the agent)? */
    async isMatchServer(pid) {
      if (!isWindows) return !!isGame(pid);
      const { out } = await run('tasklist', ['/FI', `PID eq ${Number(pid)}`, '/FO', 'CSV', '/NH']);
      return out.toLowerCase().includes('timewatch-win64-shipping');
    },
    /** What keeps match servers from starting on this PC, or ''. */
    missing() {
      if (!isWindows) return '';
      const has = (d) => fs.existsSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', d));
      const m = [['Visual C++', ['msvcp140.dll', 'vcruntime140.dll']], ['DirectX', ['XINPUT1_3.dll', 'X3DAudio1_7.dll', 'XAPOFX1_5.dll']]].filter(([, l]) => !l.every(has)).map(([n]) => n);
      return m.length ? `Windows parts are missing: ${m.join(', ')}. Run Install.bat again on that PC.` : '';
    },
    /** Linux: the Wine folder made once (takes a minute the first time). */
    async prepare() {
      if (isWindows) return;
      if (!fs.existsSync(path.join(cfg.winePrefix, 'system.reg'))) {
        log(`setting up Wine in ${cfg.winePrefix} (once)...`);
        fs.mkdirSync(cfg.winePrefix, { recursive: true });
        const { e, err } = await run(cfg.wine.replace(/wine$/, 'wineboot'), ['-u'], await wineEnv());
        if (e && !fs.existsSync(path.join(cfg.winePrefix, 'system.reg'))) throw new Error(`Wine could not be set up: ${(err || e.message).trim().split('\n').pop()}`);
      }
      await display();
    },
    close() { if (xvfb) try { xvfb.kill(); } catch { /* gone */ } },
  };
}
