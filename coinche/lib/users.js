// Comptes, sessions, jetons et roue quotidienne.
import { randomBytes, randomUUID, randomInt, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { cleanRules } from '../game/rules.js';

const derive = promisify(scrypt);
const SESSION_MS = 60 * 24 * 3600_000;
export const COOKIE_DAYS = 60;
const sha = (s) => createHash('sha256').update(s).digest('hex');

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt, 64)).toString('hex')}`;
}
async function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':').map((h) => Buffer.from(h, 'hex'));
  return timingSafeEqual(await derive(password, salt, 64), hash);
}
export function assertPassword(p) {
  if (typeof p !== 'string' || p.length < 8 || p.length > 200) throw new UserError('Choisis un mot de passe de 8 caractères ou plus.');
}
const nameKey = (name) => name.normalize('NFKC').toLocaleLowerCase('fr');

export const THEMES = {
  felt: ['petrole', 'bordeaux', 'billard', 'nuit', 'ardoise'],
  back: ['losanges', 'rayures', 'pois', 'uni'],
  suits: ['deux', 'quatre'],
  size: ['normale', 'grande'],
};

export function createUsers(db, config, now = () => new Date()) {
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: config.fuseauHoraire, dateStyle: 'short' }).format(now());
  let dummy; // même temps de réponse quand le compte n'existe pas

  const settingsOf = (u) => { try { return JSON.parse(u.settings); } catch { return {}; } };
  const pub = (u) => ({ id: u.id, name: u.name, tokens: u.tokens, canSpin: u.last_spin !== today(), settings: settingsOf(u) });

  async function openSession(userId) {
    const token = randomBytes(32).toString('base64url');
    await db.all('DELETE FROM sessions WHERE expires_at < $1', [now().getTime()]);
    await db.all('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [sha(token), userId, now().getTime() + SESSION_MS]);
    return token;
  }

  return {
    pub,
    async register({ name, password, code }) {
      if (config.codeInvitation && code !== config.codeInvitation) throw new UserError("Ce code d'invitation n'est pas le bon.", 403);
      name = typeof name === 'string' ? name.trim() : '';
      if (!/^[\p{L}\p{N}_.-]{3,16}$/u.test(name)) throw new UserError("Le nom d'utilisateur doit faire 3 à 16 lettres ou chiffres, sans espace.");
      assertPassword(password);
      const id = randomUUID();
      const rows = await db.all(
        `INSERT INTO users (id, name, name_key, password, tokens, created_at) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (name_key) DO NOTHING RETURNING *`,
        [id, name, nameKey(name), await hashPassword(password), config.jetonsDeDepart, now().toISOString()]);
      if (!rows.length) throw new UserError("Ce nom d'utilisateur est déjà pris.", 409);
      return { user: rows[0], token: await openSession(id) };
    },
    async login({ name, password }) {
      if (typeof name !== 'string' || typeof password !== 'string' || password.length > 200) throw new UserError('Nom ou mot de passe incorrect.', 401);
      const u = await db.one('SELECT * FROM users WHERE name_key = $1', [nameKey(name.trim())]);
      dummy ??= await hashPassword('x');
      const ok = await checkPassword(password, u?.password ?? dummy);
      if (!u || !ok) throw new UserError('Nom ou mot de passe incorrect.', 401);
      return { user: u, token: await openSession(u.id) };
    },
    logout: (token) => db.all('DELETE FROM sessions WHERE token_hash = $1', [sha(token)]),
    bySession: (token) => (token ? db.one(
      'SELECT u.* FROM users u JOIN sessions s ON s.user_id = u.id WHERE s.token_hash = $1 AND s.expires_at > $2', [sha(token), now().getTime()]) : null),
    byId: (id) => db.one('SELECT * FROM users WHERE id = $1', [id]),

    async saveSettings(user, input) {
      const s = settingsOf(user);
      for (const k of Object.keys(THEMES)) if (THEMES[k].includes(input?.[k])) s[k] = input[k];
      if (input?.presets && typeof input.presets === 'object' && !Array.isArray(input.presets)) {
        s.presets = Object.entries(input.presets).slice(0, 12)
          .map(([n, r]) => [n.trim().slice(0, 30), cleanRules(r)]).filter(([n]) => n && n !== '__proto__');
        s.presets = Object.fromEntries(s.presets);
      }
      return db.one('UPDATE users SET settings = $1 WHERE id = $2 RETURNING *', [JSON.stringify(s), user.id]);
    },

    /** Un seul tirage par jour : la condition est dans la requête, deux clics simultanés ne paient qu'une fois. */
    async spin(userId) {
      const index = randomInt(config.roue.length), day = today();
      const u = await db.one(
        'UPDATE users SET tokens = tokens + $1, last_spin = $2 WHERE id = $3 AND (last_spin IS NULL OR last_spin <> $2) RETURNING *',
        [config.roue[index], day, userId]);
      if (!u) throw new UserError('Tu as déjà tourné la roue aujourd’hui. Reviens demain.', 409);
      return { index, gain: config.roue[index], user: u };
    },

    /** Prélève la mise de tous les joueurs, ou de personne si l'un d'eux n'a pas assez. */
    async takeStakes(gameId, userIds, amount) {
      try {
        await db.tx([...userIds].sort().flatMap((id) => [
          ['UPDATE users SET tokens = tokens - $1 WHERE id = $2', [amount, id]],
          ['INSERT INTO stakes (game_id, user_id, amount) VALUES ($1, $2, $3)', [gameId, id, amount]],
        ]));
      } catch (e) {
        if (/check/i.test(e.message)) throw new UserError("Un joueur n'a pas assez de jetons pour cette mise.");
        throw e;
      }
    },
    /** gains : { userId: jetons reçus }. Clôt les mises de la partie. */
    settle: (gameId, gains) => db.tx([
      ...Object.entries(gains).sort().map(([id, n]) => [
        `UPDATE users SET tokens = tokens + $1 WHERE id = $2
         AND EXISTS (SELECT 1 FROM stakes WHERE game_id = $3)`, [n, id, gameId]]),
      ['DELETE FROM stakes WHERE game_id = $1', [gameId]],
    ]),
    /** Au démarrage : les parties en cours ont été perdues, on rend les mises. */
    refundAll: () => db.tx([
      [`UPDATE users SET tokens = tokens + (SELECT SUM(amount) FROM stakes WHERE stakes.user_id = users.id)
        WHERE id IN (SELECT user_id FROM stakes)`, []],
      ['DELETE FROM stakes', []],
    ]),
  };
}
