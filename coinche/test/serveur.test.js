import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { startServer } from '../server.js';
import { payouts } from '../lib/tables.js';
import { openDb } from '../lib/db.js';
import { createUsers } from '../lib/users.js';
import { config } from '../config.js';

const FAST = { delaiRobot: 0, delaiFinDePli: 0, delaiAbsent: 50, delaiAbandon: 100 };
const until = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error('délai dépassé'); await new Promise((r) => setTimeout(r, 5)); } };

async function client(port, name) {
  const base = `http://localhost:${port}`;
  const c = { cookie: '', me: null, table: null, errors: [] };
  c.post = async (path, body = {}) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie: c.cookie }, body: JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) c.cookie = set.split(';')[0];
    return { status: r.status, ...(await r.json()) };
  };
  c.open = () => new Promise((ok, ko) => {
    c.ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { cookie: c.cookie, origin: base } });
    c.ws.on('open', ok); c.ws.on('error', ko);
    c.ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.type === 'table') { c.table = m.table; c.auto?.(m.table); }
      if (m.type === 'me') c.me = m.me;
      if (m.type === 'left') c.table = null;
      if (m.type === 'error') c.errors.push(m.message);
    });
  });
  c.send = (m) => c.ws.send(JSON.stringify(m));
  // Joue tout seul, comme un humain très rapide.
  c.autoplay = () => {
    let last = '';
    c.auto = (t) => {
      const g = t.game; if (!g) return;
      const key = JSON.stringify([g.phase, g.hand.length, g.bids.length, g.history.length, g.dealer]);
      if (g.phase === 'dealEnd' && last !== key) { last = key; c.send({ type: 'next' }); }
      if (g.turn !== t.me || last === key) return;
      if (g.phase === 'play' && g.legal.length) { last = key; c.send({ type: 'play', card: g.legal[0] }); }
      if (g.phase === 'surcoinche') { last = key; c.send({ type: 'bid', action: { type: 'pass' } }); }
      if (g.phase === 'bidding') { last = key; c.send({ type: 'bid', action: g.options.minValue === 80 ? { type: 'bid', value: 80, trump: 'H' } : { type: 'pass' } }); }
    };
  };
  const r = await c.post('/api/register', { name, password: 'motdepasse' });
  assert.equal(r.status, 200, r.error);
  await c.open();
  await until(() => c.me);
  return c;
}

async function scenario(options) {
  const s = await startServer({ port: 0, dbFile: ':memory:', config: FAST, ...options });
  try {
    const [a, b, c] = await Promise.all(['Alice', 'Bruno', 'Chloé'].map((n) => client(s.port, n)));
    // Comptes
    assert.equal((await a.post('/api/register', { name: 'ALICE', password: 'motdepasse' })).status, 409);
    assert.equal((await b.post('/api/login', { name: 'alice', password: 'mauvais-mdp' })).status, 401);
    // Roue : dix clics simultanés, un seul gain
    const spins = await Promise.all(Array.from({ length: 10 }, () => a.post('/api/spin')));
    const won = spins.filter((x) => x.status === 200);
    assert.equal(won.length, 1);
    assert.equal(won[0].me.tokens, 1000 + won[0].gain);
    assert.equal(config.roue[won[0].index], won[0].gain);
    // Réglages
    const st = await a.post('/api/settings', { felt: 'bordeaux', back: '<x>', presets: { Maison: { target: 500, coincheMult: 3 } } });
    assert.equal(st.me.settings.felt, 'bordeaux'); assert.ok(!st.me.settings.back);
    assert.equal(st.me.settings.presets.Maison.coincheMult, 3);
    // Table à 3 humains et 1 robot, avec mise
    const start = { a: 1000 + won[0].gain, b: 1000, c: 1000 };
    a.send({ type: 'create', stake: 100, rules: { target: 300 } });
    await until(() => a.table);
    b.send({ type: 'join', code: a.table.code, seat: 2 }); c.send({ type: 'join', code: a.table.code, seat: 1 });
    await until(() => a.table.seats.filter(Boolean).length === 3);
    [a, b, c].forEach((p) => p.autoplay());
    b.send({ type: 'start' });
    await until(() => b.errors.length);
    a.send({ type: 'start' }); a.send({ type: 'start' });
    await until(() => [a, b, c].every((p) => p.table?.payout));
    const w = a.table.game.winner;
    await until(() => a.me.tokens + b.me.tokens + c.me.tokens === start.a + 2000);
    const delta = [a.me.tokens - start.a, b.me.tokens - 1000, c.me.tokens - 1000];
    assert.deepEqual(delta, w === 0 ? [50, 50, -100] : [-100, -100, 200]);
    assert.equal(a.table.seats[3].bot, true);
    // Revanche puis tout le monde part : mises rendues
    const before = [a, b, c].map((p) => p.me.tokens);
    [a, b, c].forEach((p) => { p.auto = null; });
    a.send({ type: 'again' }); await until(() => !a.table.game);
    a.send({ type: 'start' }); await until(() => a.table.game && b.me.tokens === before[1] - 100);
    [a, b, c].forEach((p) => p.ws.close());
    await until(() => !s.tables.tables.size);
    await until(async () => (await s.db.all('SELECT * FROM stakes')).length === 0);
    const rows = await s.db.all('SELECT name, tokens FROM users ORDER BY name');
    assert.deepEqual(rows.map((r) => r.tokens), before);
  } finally { await s.close(); }
}

test('partage du pot', () => {
  const P = (...seats) => seats.map((seat) => ({ id: `u${seat}`, seat }));
  assert.deepEqual(payouts(P(0, 1), 0, 100), { u0: 200 });
  assert.deepEqual(payouts(P(0, 1, 2, 3), 1, 100), { u1: 200, u3: 200 });
  assert.deepEqual(payouts(P(0, 1, 2), 0, 50), { u0: 75, u2: 75 });
});

test('partie en ligne complète (SQLite)', () => scenario({}));

test('partie en ligne complète (Postgres)', async () => {
  const pg = await PGlite.create();
  const srv = new PGLiteSocketServer({ db: pg, port: 54329, host: '127.0.0.1', maxConnections: 10 });
  await srv.start();
  try { await scenario({ databaseUrl: 'postgres://postgres:postgres@127.0.0.1:54329/postgres?sslmode=disable' }); } finally { await srv.stop(); await pg.close(); }
});

test("code d'invitation, fichiers privés, connexion sans compte", async () => {
  const s = await startServer({ port: 0, dbFile: ':memory:', config: { ...FAST, codeInvitation: 'belote' } });
  try {
    const u = `http://localhost:${s.port}`;
    const reg = (code) => fetch(`${u}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Zoe', password: 'motdepasse', code }) });
    assert.equal((await reg('non')).status, 403); assert.equal((await reg('belote')).status, 200);
    for (const p of ['/..%2fpackage.json', '/%2e%2e/data/coinche.db', '/../server.js']) assert.equal((await fetch(u + p)).status, 404);
    await assert.rejects(new Promise((ok, ko) => { const w = new WebSocket(`ws://localhost:${s.port}/ws`, { origin: u }); w.on('open', ok); w.on('error', ko); }));
  } finally { await s.close(); }
});

test('la roue revient le lendemain à minuit, heure de Paris ; mise refusée si trop pauvre ; remboursement au démarrage', async () => {
  const db = await openDb({ file: ':memory:' });
  let now = new Date('2026-06-01T21:50:00Z'); // 23 h 50 à Paris
  const users = createUsers(db, config, () => now);
  const { user } = await users.register({ name: 'Paul', password: 'motdepasse' });
  const { user: v } = await users.register({ name: 'Rose', password: 'motdepasse' });
  await users.spin(user.id);
  await assert.rejects(users.spin(user.id));
  now = new Date('2026-06-01T22:05:00Z');
  await users.spin(user.id);
  await db.all('UPDATE users SET tokens = 1000 WHERE id = $1', [user.id]);
  await db.all('UPDATE users SET tokens = 10 WHERE id = $1', [v.id]);
  await assert.rejects(users.takeStakes('g', [user.id, v.id], 50), /assez de jetons/);
  assert.equal((await users.byId(user.id)).tokens, 1000, "personne n'est débité");
  await users.takeStakes('g', [user.id], 50);
  await users.refundAll();
  assert.equal((await users.byId(user.id)).tokens, 1000);
  await db.close();
});

test('quitter puis revenir, coupure générale puis reprise', async () => {
  const s = await startServer({ port: 0, dbFile: ':memory:', config: { ...FAST, delaiAbandon: 3000, delaiAbsent: 3000 } });
  try {
    const [a, b] = await Promise.all(['Alice', 'Bruno'].map((n) => client(s.port, n)));
    a.send({ type: 'create', stake: 50, rules: { turnSeconds: 0, target: 200 } });
    await until(() => a.table);
    const { code } = a.table;
    b.send({ type: 'join', code, seat: 1 }); await until(() => b.table);
    a.send({ type: 'start' }); await until(() => b.table.game);
    b.send({ type: 'leave' }); await until(() => !b.table);
    await until(() => a.table.seats[1].away);
    b.send({ type: 'join', code }); await until(() => b.table?.game && !b.table.seats[1].away);
    // Tout le monde perd le réseau : la partie attend, puis reprend.
    a.ws.close(); b.ws.close();
    const g = s.tables.tables.get(code).game;
    await until(() => !s.tables.online.size);
    const state = () => JSON.stringify([g.bids, g.played, g.history.length]);
    const before = state();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(state(), before, 'partie en pause');
    a.table = null; b.table = null;
    await a.open(); await b.open();
    await until(() => a.table?.game && b.table?.game);
    a.autoplay(); b.autoplay(); a.auto(a.table); b.auto(b.table);
    await until(() => a.table.payout && b.table.payout);
    await until(() => a.me.tokens + b.me.tokens === 2000 && a.me.tokens !== 950 && b.me.tokens !== 950 || Math.abs(a.me.tokens - b.me.tokens) === 100);
  } finally { await s.close(); }
});
