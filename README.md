# La Coinche

Jeu de coinche en ligne entre amis : comptes, tables privées par code, robots pour compléter,
règles de comptage réglables, mises en jetons fictifs et roue quotidienne.

## Essayer sur ton ordinateur

Il faut [Node.js](https://nodejs.org) 22.13 ou plus récent.

```bash
npm install
npm start
```

Ouvre http://localhost:3000. Pour jouer à deux comptes, ouvre une fenêtre de navigation privée.

## Mettre sur GitHub

Crée un dépôt vide sur GitHub, puis dans ce dossier :

```bash
git init -b main
git add .
git commit -m "Jeu de coinche"
git remote add origin https://github.com/TON-NOM/coinche.git
git push -u origin main
```

## Mettre en ligne pour tes amis

GitHub garde le code, mais ne fait pas tourner le serveur. Une solution gratuite :

1. **La base de données** : crée un projet sur [Neon](https://neon.com) et copie l'adresse de connexion (`postgresql://...`).
2. **Le serveur** : sur [Render](https://render.com), choisis *New > Blueprint* et sélectionne ton dépôt GitHub.
3. Render demande deux valeurs :
   - `DATABASE_URL` : l'adresse copiée chez Neon ;
   - `CODE_INVITATION` : un mot de ton choix, que tes amis taperont pour s'inscrire.
4. Envoie l'adresse du site et le code à tes amis.

Sans `DATABASE_URL`, les comptes sont dans un fichier local que Render gratuit efface à chaque redémarrage.
La version gratuite s'endort aussi après 15 minutes sans visite : la première page met alors environ une minute à s'ouvrir.

Mets à jour le site quand personne ne joue : un redémarrage annule les parties en cours et rend les mises.

## Personnaliser

| Je veux changer... | Où |
| --- | --- |
| Les règles d'une partie | Dans le jeu, « Créer une table » |
| Le tapis, le dos et la taille des cartes | Dans le jeu, « Apparence » |
| Le nom du jeu, la roue, les mises, les jetons de départ | `config.js` |
| Les règles proposées par défaut | `DEFAULT_RULES` dans `game/rules.js` |
| La valeur des cartes | `VALUES` dans `game/rules.js` |
| La formule de calcul d'une donne | `scoreDeal` dans `game/rules.js` |
| Les couleurs de l'interface | Le haut de `public/style.css` |
| L'écran de jeu | `public/app.js` |

## Comment marchent les jetons

- Chaque compte démarre avec 1 000 jetons. Ils sont fictifs et n'ont aucune valeur en argent.
- La roue se tourne une fois par jour et se recharge à minuit, heure de Paris. Le tirage est fait par le serveur.
- La mise est prélevée au lancement. Les humains de l'équipe gagnante se partagent le pot.
- S'il n'y a que des robots dans une équipe, rien n'est misé.
- Un joueur parti ou déconnecté est remplacé par un robot, et peut revenir. Si tout le monde part, les mises sont rendues.

## Dépannage

```bash
npm run admin -- liste
npm run admin -- jetons Margaux +500
npm run admin -- motdepasse Margaux
```

Il n'y a pas d'e-mail dans les comptes : un mot de passe oublié se change avec cette dernière commande.
Pour agir sur le site en ligne, mets d'abord la même `DATABASE_URL` dans un fichier `.env`.

## Tests

`npm test` joue des centaines de parties et vérifie le comptage, les mises et la roue.

La police Bricolage Grotesque est sous licence SIL Open Font (voir `public/fonts`).
