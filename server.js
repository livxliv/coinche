import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { config as defaults } from './config.js';
import { openDb } from './lib/db.js';
import { createUsers, UserError, COOKIE_DAYS } from './lib/users.js';
import { Tables } from './lib/tables.js';
import { DEFAULT_RULES } from './game/rules.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
};
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export async function startServer({ port = 3000, databaseUrl, dbFile = join(ROOT, 'data', 'coinche.db'), config: overrides } = {}) {
  const config = { ...defaults, codeInvitation: '', ...overrides };
  const db = await openDb({ url: databaseUrl, file: dbFile });
  const users = createUsers(db, config);
  await users.refundAll();

  const sockets = new Map(); // userId -> Set<ws>
  const send = (id, msg) => { const s = JSON.stringify(msg); for (const ws of sockets.get(id) ?? []) if (ws.readyState === 1) ws.send(s); };
  const sendMe = async (id) => { const u = await users.byId(id); if (u) send(id, { type: 'me', me: users.pub(u) }); };
  const tables = new Tables({
    users, config, send,
    onTokens: (ids) => { for (const id of ids) sendMe(id).catch((e) => console.error(e)); },
    onList: () => { const list = tables.list(); for (const id of sockets.keys()) send(id, { type: 'list', list }); },
  });

  // --- Limite les essais de mot de passe et les inscriptions en rafale.
  const attempts = new Map();
  const limit = (key, max, ms) => {
    const now = Date.now(), a = (attempts.get(key) ?? []).filter((t) => now - t < ms);
    if (a.length >= max) throw new UserError('Trop d’essais. Attends quelques minutes.', 429);
    a.push(now); attempts.set(key, a);
  };
  const sweep = setInterval(() => { const now = Date.now(); for (const [k, a] of attempts) if (now - a.at(-1) > 3600_000) attempts.delete(k); }, 600_000);

  const cookieToken = (req) => /(?:^|;\s*)session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  const isHttps = (req) => (req.headers['x-forwarded-proto'] ?? '').split(',')[0] === 'https';
  const setCookie = (req, res, token) => res.setHeader('Set-Cookie',
    `session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? COOKIE_DAYS * 86400 : 0}${isHttps(req) ? '; Secure' : ''}`);

  async function body(req) {
    if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new UserError('Requête invalide.', 415);
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 50_000) throw new UserError('Requête trop longue.', 413); }
    try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' ? v : {}; } catch { throw new UserError('Requête invalide.'); }
  }

  const api = {
    'GET /api/config': async () => ({
      nom: config.nomDuJeu, roue: config.roue, mises: config.misesProposees, code: !!config.codeInvitation, rules: DEFAULT_RULES,
    }),
    'GET /api/me': async (req, res, user) => ({ me: user && users.pub(user) }),
    'POST /api/register': async (req, res) => {
      const b = await body(req);
      limit('reg', 60, 3600_000);
      const { user, token } = await users.register(b);
      setCookie(req, res, token);
      return { me: users.pub(user) };
    },
    'POST /api/login': async (req, res) => {
      const b = await body(req);
      limit(`login:${String(b.name).trim().toLowerCase().slice(0, 40)}`, 10, 600_000);
      const { user, token } = await users.login(b);
      setCookie(req, res, token);
      return { me: users.pub(user) };
    },
    'POST /api/logout': async (req, res) => {
      await body(req);
      const t = cookieToken(req);
      if (t) await users.logout(t);
      setCookie(req, res, '');
      return {};
    },
    'POST /api/settings': async (req, res, user) => ({ me: users.pub(await users.saveSettings(need(user), await body(req))) }),
    'POST /api/spin': async (req, res, user) => {
      await body(req);
      const r = await users.spin(need(user).id);
      return { index: r.index, gain: r.gain, me: users.pub(r.user) };
    },
  };
  const need = (u) => { if (!u) throw new UserError('Connecte-toi d’abord.', 401); return u; };

  async function serveFile(path, res) {
    let rel; try { rel = normalize(decodeURIComponent(path)); } catch { rel = ''; }
    if (rel === '/' || rel === sep) rel = 'index.html';
    const file = join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + sep) || !TYPES[extname(file)]) { res.writeHead(404).end('Page introuvable'); return; }
    try {
      const data = await readFile(file);
      res.writeHead(200, {
        'Content-Type': TYPES[extname(file)], 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': file.endsWith('.woff2') ? 'public, max-age=31536000' : 'no-cache',
      }).end(data);
    } catch { res.writeHead(404).end('Page introuvable'); }
  }

  const http = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const route = api[`${req.method} ${path}`];
    if (!route) {
      if (path.startsWith('/api/') || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end();
      return serveFile(path, res);
    }
    let status = 200, out;
    try { out = await route(req, res, await users.bySession(cookieToken(req))); } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      status = e.status ?? 500;
      out = { error: e instanceof UserError ? e.message : 'Le serveur a rencontré un problème. Réessaie.' };
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(out));
  });

  // --- Temps réel
  const wss = new WebSocketServer({ noServer: true, maxPayload: 20_000 });
  http.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => {});
    try {
      const sameSite = req.headers.origin && new URL(req.headers.origin).host === req.headers.host;
      const user = req.url === '/ws' && sameSite ? await users.bySession(cookieToken(req)) : null;
      if (!user) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
      wss.handleUpgrade(req, socket, head, (ws) => connect(ws, user.id));
    } catch (e) { console.error(e); socket.destroy(); }
  });

  function connect(ws, id) {
    const mine = sockets.get(id) ?? new Set();
    sockets.set(id, mine.add(ws));
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    let budget = 40;
    const refill = setInterval(() => { budget = Math.min(40, budget + 10); }, 1000);
    ws.on('message', async (raw) => {
      if (budget-- <= 0) return;
      try {
        let m; try { m = JSON.parse(raw); } catch { return; }
        if (m?.type === 'ping') return;
        const user = await users.byId(id);
        switch (m?.type) {
          case 'create': tables.create(user, m); break;
          case 'join': tables.join(user, m.code, m.seat); break;
          case 'leave': await tables.leave(user); break;
          case 'start': await tables.start(user); break;
          case 'again': tables.again(user); break;
          case 'bid': case 'play': case 'next': tables.act(user, m); break;
        }
      } catch (e) {
        if (!(e instanceof UserError)) console.error(e);
        ws.send(JSON.stringify({ type: 'error', message: e instanceof UserError ? e.message : 'Le serveur a rencontré un problème. Réessaie.' }));
      }
    });
    ws.on('close', () => {
      clearInterval(refill);
      mine.delete(ws);
      if (!mine.size) { sockets.delete(id); tables.setOnline(id, false); }
    });
    ws.send(JSON.stringify({ type: 'list', list: tables.list() }));
    sendMe(id).catch((e) => console.error(e));
    if (!tables.online.has(id)) { tables.setOnline(id, true); tables.resume(id); }
    else if (tables.tableOf(id)) tables.push(tables.tableOf(id));
    const t = tables.tableOf(id), left = t?.seats.find((s) => s?.id === id)?.left;
    if (!t || left) ws.send(JSON.stringify({ type: 'left', resume: left ? t.code : undefined }));
  }
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
  }, 25_000);

  await new Promise((ok, ko) => { http.once('error', ko); http.listen(port, ok); });
  return {
    port: http.address().port, tables, users, db,
    async close() {
      tables.closed = true;
      clearInterval(heartbeat); clearInterval(sweep);
      for (const t of [...tables.tables.values()]) { clearTimeout(t.timer); clearTimeout(t.abandon); }
      for (const ws of wss.clients) ws.terminate();
      http.closeAllConnections();
      await new Promise((ok) => http.close(ok));
      await db.close();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));
  const s = await startServer({
    port: Number(process.env.PORT) || 3000,
    databaseUrl: process.env.DATABASE_URL,
    config: { codeInvitation: process.env.CODE_INVITATION ?? '' },
  });
  console.log(`Coinche prête : http://localhost:${s.port}`);
}
