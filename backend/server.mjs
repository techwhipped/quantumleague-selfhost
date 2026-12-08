// Quantum League Self-Host: the backend. First start: node setup.mjs. Then: node server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './src/store.mjs';
import { createMatches } from './src/matches.mjs';
import { createGame, loadCatalog } from './src/game.mjs';
import { createApi } from './src/api.mjs';
import { makeCatalog, pakOf } from './make-catalog.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hostOf = (h) => String(h || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
const decode = (x) => { try { return decodeURIComponent(x); } catch { return ''; } };

// The game's item list, made from the host's own game copy (make-catalog.mjs): by the installer, or here from the game the server machine on this PC uses.
function catalogFile(dir) {
  for (const f of [path.join(dir, 'catalog.json'), path.join(here, 'data', 'catalog.json')]) if (fs.existsSync(f)) return f;
  const f = path.join(dir, 'catalog.json');
  let game = '';
  try { game = JSON.parse(fs.readFileSync(path.join(here, '..', 'agent', 'data', 'agent.json'), 'utf8')).game || ''; } catch { /* no server machine here */ }
  if (!game) throw new Error('The item list is missing. Run the installer again, or: node backend/make-catalog.mjs "path to TimeWatch-Win64-Shipping.exe"');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(makeCatalog(pakOf(game))));
  return f;
}

export function createServer({ dir = path.join(here, 'data') } = {}) {
  const store = openStore(dir), cat = loadCatalog(catalogFile(dir));
  const matches = createMatches(store, cat.tiers), game = createGame(store, matches, cat), api = createApi(store, matches, game);
  const timer = setInterval(() => matches.tick(), 1000);

  async function answer(req, raw) {
    const parts = req.url.split('?')[0].split('/').filter(Boolean).map(decode);
    const ctx = { remote: (req.socket.remoteAddress || '').replace(/^::ffff:/, ''), host: hostOf(req.headers.host), token: /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1] || '' };
    // behind a reverse proxy or tunnel on this PC (trustProxy in config.json)
    if (store.config.trustProxy && /^(127\.|::1)/.test(ctx.remote) && req.headers['x-forwarded-for']) ctx.remote = String(req.headers['x-forwarded-for']).split(',').pop().trim();
    // opened on this PC itself (not through a proxy or tunnel on it, and not a website that points its name at this PC)
    ctx.here = /^(127\.|::1$)/.test(ctx.remote) && /^(127\.|localhost$|::1$)/.test(ctx.host) && !['x-forwarded-for', 'forwarded', 'cf-connecting-ip', 'x-real-ip'].some((h) => req.headers[h]);
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { /* {} */ }
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    if (parts[0] === 'p' && parts.length >= 3) { // a player's game: /p/<its session>/...
      ctx.player = store.session(parts[1], 'game');
      if (ctx.player) ctx.player.lastSeen = Date.now();
      return { body: await game.handle(parts.slice(2).join('/'), body, ctx) };
    }
    if (parts[0] === 'm' && parts.length >= 3) { // a match server: /m/<match>.<secret>/...
      ctx.server = matches.matchServer(...parts[1].split('.'));
      return ctx.server ? { body: await game.handle(parts.slice(2).join('/'), body, ctx) } : { status: 403, body: { success: false } };
    }
    if (parts[0] === 'ql.json') return { body: { app: 'quantumleague-selfhost', protocol: 1, name: store.config.name } };
    if (parts[0] === 'admin' && parts.length === 2 && /^(logo|banner|mark|hero)\.png$/.test(parts[1])) return { body: fs.readFileSync(path.join(here, 'public', parts[1])), type: 'image/png', raw: true };
    if ((parts[0] === 'admin' && parts.length === 1) || parts.length === 0) return { body: fs.readFileSync(path.join(here, 'admin.html'), 'utf8'), type: 'text/html; charset=utf-8' };
    if (parts[0] === 'api' && req.method === 'POST') return api(parts.slice(1).join('/'), body, ctx);
    return { status: 404, body: { error: 'not found' } };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on('error', () => {});
    req.on('data', (c) => { size += c.length; if (size > 262144) req.destroy(); else chunks.push(c); });
    req.on('end', async () => {
      let r;
      try { r = await answer(req, Buffer.concat(chunks).toString('utf8')); }
      catch (e) { store.log(`error on /${req.url.split('/')[1]}: ${e.stack}`); r = { status: 500, body: { error: 'Something went wrong.' } }; }
      res.writeHead(r.status || 200, { 'Content-Type': r.type || 'application/json', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Cache-Control': r.raw ? 'max-age=3600' : 'no-store' });
      res.end(r.type ? r.body : JSON.stringify(r.body));
    });
  });
  server.on('close', () => { clearInterval(timer); store.flush(); });
  return { server, store, matches };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let made;
  try { made = createServer({ dir: process.env.QL_DATA || undefined }); } catch (e) { console.error(e.message); process.exit(1); }
  const { server, store } = made;
  const port = store.config.port || 8090, host = store.config.bind || '127.0.0.1';
  server.on('error', (e) => { store.log(e.code === 'EADDRINUSE' ? `port ${port} is in use: is the backend already running?` : String(e)); process.exit(1); });
  server.listen(port, host, () => store.log(`${store.config.name}: listening on ${host}:${port}, admin page: http://127.0.0.1:${port}/admin${(store.config.admins || []).length || store.config.adminHash ? '' : `#setup=${store.config.setupCode} (create your admin account there)`}`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { store.flush(); process.exit(0); });
}
