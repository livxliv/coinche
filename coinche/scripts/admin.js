// Dépannage en ligne de commande :
//   npm run admin -- liste
//   npm run admin -- jetons <nom> <+500 ou -200>
//   npm run admin -- motdepasse <nom>        (affiche un nouveau mot de passe)
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../lib/db.js';
import { hashPassword } from '../lib/users.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));
const db = await openDb({ url: process.env.DATABASE_URL, file: join(ROOT, 'data', 'coinche.db') });
const [cmd, name, arg] = process.argv.slice(2);
const key = name?.normalize('NFKC').toLocaleLowerCase('fr');
const found = (rows) => { if (!rows.length) console.log(`Aucun compte « ${name} ».`); return rows.length; };

if (cmd === 'liste') console.table(await db.all('SELECT name AS nom, tokens AS jetons, last_spin AS derniere_roue FROM users ORDER BY tokens DESC'));
else if (cmd === 'jetons' && name && Number.isInteger(Number(arg))) {
  const rows = await db.all('UPDATE users SET tokens = tokens + $1 WHERE name_key = $2 RETURNING tokens', [Number(arg), key]);
  if (found(rows)) console.log(`${name} a maintenant ${rows[0].tokens} jetons.`);
} else if (cmd === 'motdepasse' && name) {
  const password = randomBytes(6).toString('base64url');
  const rows = await db.all('UPDATE users SET password = $1 WHERE name_key = $2 RETURNING id', [await hashPassword(password), key]);
  if (found(rows)) {
    await db.all('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    console.log(`Nouveau mot de passe de ${name} : ${password}`);
  }
} else console.log('Commandes : liste | jetons <nom> <+500> | motdepasse <nom>');
await db.close();
