// Base de données : un fichier SQLite par défaut, Postgres si DATABASE_URL est défini.
// Les requêtes utilisent $1, $2... dans les deux cas.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    tokens INTEGER NOT NULL CHECK (tokens >= 0),
    last_spin TEXT,
    settings TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  )`,
  // Mises bloquées par les parties en cours : rendues si le serveur redémarre.
  `CREATE TABLE IF NOT EXISTS stakes (
    game_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    PRIMARY KEY (game_id, user_id)
  )`,
];

/** Renvoie { all(sql, params), one(sql, params), tx([[sql, params], ...]), close() } */
export async function openDb({ url, file }) {
  const db = url ? await postgres(url) : await sqlite(file);
  for (const sql of SCHEMA) await db.all(sql);
  db.one = async (sql, params) => (await db.all(sql, params))[0] ?? null;
  return db;
}

async function sqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const conn = new DatabaseSync(file);
  conn.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const run = (sql, params = []) => conn.prepare(sql.replace(/\$(\d+)/g, '?$1')).all(...params);
  return {
    all: async (sql, params) => run(sql, params),
    tx: async (list) => {
      conn.exec('BEGIN IMMEDIATE');
      try {
        const out = list.map(([sql, params]) => run(sql, params));
        conn.exec('COMMIT');
        return out;
      } catch (e) { conn.exec('ROLLBACK'); throw e; }
    },
    close: async () => conn.close(),
  };
}

async function postgres(url) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  pool.on('error', (e) => console.error('Postgres :', e.message));
  return {
    all: async (sql, params) => (await pool.query(sql, params)).rows,
    tx: async (list) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = [];
        for (const [sql, params] of list) out.push((await c.query(sql, params)).rows);
        await c.query('COMMIT');
        return out;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    },
    close: () => pool.end(),
  };
}
