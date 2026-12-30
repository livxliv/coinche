// Cartes, valeurs et comptage des points.
// C'est LE fichier à modifier pour inventer tes propres calculs.

export const SUITS = ['S', 'H', 'D', 'C']; // pique, cœur, carreau, trèfle
export const RANKS = ['7', '8', '9', 'J', 'Q', 'K', '10', 'A'];

// Points de chaque carte. Chaque barème totalise 152, plus 10 pour le dernier pli.
export const VALUES = {
  plain: { 7: 0, 8: 0, 9: 0, J: 2, Q: 3, K: 4, 10: 10, A: 11 },
  trump: { 7: 0, 8: 0, Q: 3, K: 4, 10: 10, A: 11, 9: 14, J: 20 },
  SA: { 7: 0, 8: 0, 9: 0, J: 2, Q: 3, K: 4, 10: 10, A: 19 },
  TA: { 7: 0, 8: 0, Q: 1, K: 3, 10: 5, A: 6, 9: 9, J: 14 },
};
const ORDER = {
  plain: ['7', '8', '9', 'J', 'Q', 'K', '10', 'A'],
  trump: ['7', '8', 'Q', 'K', '10', 'A', '9', 'J'],
};
export const LAST_TRICK = 10;

// Règles par défaut d'une table. Chaque joueur peut les changer dans l'interface
// et enregistrer ses propres modèles.
export const DEFAULT_RULES = {
  target: 1000, // score à atteindre
  scoring: 'made+contract', // ou 'contract' : on ne marque que le contrat
  mustBeatDefense: false, // l'attaque doit aussi faire plus que la défense
  round: true, // arrondir les points des cartes à la dizaine
  failPoints: 160, // points de la défense quand le contrat chute
  capotContract: 250, // valeur du contrat « capot »
  capotPoints: 250, // points marqués quand une équipe fait tous les plis
  coincheMult: 2,
  surcoincheMult: 4,
  coincheOn: 'all', // 'all' : (points + contrat) x 2 ; 'contract' : points + contrat x 2
  belote: 20,
  beloteCounts: true, // la belote aide à réussir le contrat
  beloteTA: false, // à tout atout, chaque roi + dame d'une couleur compte
  allowTA: true,
  allowSA: true,
  turnSeconds: 60, // temps pour jouer, 0 = illimité
};

const int = (min, max) => (v) => (Number.isInteger(v) && v >= min && v <= max);
const bool = (v) => typeof v === 'boolean';
const oneOf = (...xs) => (v) => xs.includes(v);
const CHECK = {
  target: int(100, 10000), scoring: oneOf('made+contract', 'contract'), mustBeatDefense: bool,
  round: bool, failPoints: int(0, 1000), capotContract: int(190, 2000), capotPoints: int(0, 2000),
  coincheMult: int(1, 10), surcoincheMult: int(1, 20), coincheOn: oneOf('all', 'contract'),
  belote: int(0, 200), beloteCounts: bool, beloteTA: bool, allowTA: bool, allowSA: bool,
  turnSeconds: int(0, 600),
};

/** Garde les règles valides et complète le reste avec les valeurs par défaut. */
export function cleanRules(input) {
  const out = { ...DEFAULT_RULES };
  if (input && typeof input === 'object') {
    for (const k of Object.keys(CHECK)) if (CHECK[k](input[k])) out[k] = input[k];
  }
  return out;
}

export const suitOf = (card) => card[0];
export const rankOf = (card) => card.slice(1);
export const fullDeck = () => SUITS.flatMap((s) => RANKS.map((r) => s + r));

/** trump : une couleur, 'TA' (tout atout) ou 'SA' (sans atout). */
export const isTrump = (card, trump) => trump === 'TA' || suitOf(card) === trump;

export function cardPoints(card, trump) {
  const table = trump === 'TA' || trump === 'SA' ? VALUES[trump]
    : isTrump(card, trump) ? VALUES.trump : VALUES.plain;
  return table[rankOf(card)];
}
export const strength = (card, trump) =>
  ORDER[isTrump(card, trump) ? 'trump' : 'plain'].indexOf(rankOf(card));

/** Index, dans le pli, de la carte qui l'emporte. trick : [{ seat, card }] */
export function winningIndex(trick, trump) {
  let best = 0;
  for (let i = 1; i < trick.length; i++) {
    const a = trick[i].card, b = trick[best].card;
    if (suitOf(a) === suitOf(b)) {
      if (strength(a, trump) > strength(b, trump)) best = i;
    } else if (suitOf(a) === trump) best = i;
  }
  return best;
}

/** Cartes autorisées : fournir, couper, monter à l'atout, sauf partenaire maître. */
export function legalCards(hand, trick, trump, seat) {
  if (!trick.length) return [...hand];
  const led = suitOf(trick[0].card);
  const win = trick[winningIndex(trick, trump)];
  const higher = (cards) => {
    const up = cards.filter((c) => strength(c, trump) > strength(win.card, trump));
    return up.length ? up : cards;
  };
  const follow = hand.filter((c) => suitOf(c) === led);
  if (follow.length) return led === trump || trump === 'TA' ? higher(follow) : follow;
  if (win.seat % 2 === seat % 2) return [...hand];
  const trumps = hand.filter((c) => suitOf(c) === trump);
  if (!trumps.length) return [...hand];
  return suitOf(win.card) === trump ? higher(trumps) : trumps;
}

/**
 * Compte les points d'une donne.
 * contract : { team, value, trump, capot, coinche: 0 | 1 | 2 }
 * points   : points des cartes par équipe, dix de der compris
 * tricks   : nombre de plis par équipe
 * belotes  : nombre de belotes par équipe
 */
export function scoreDeal({ contract, points, tricks, belotes }, rules) {
  const att = contract.team, def = 1 - att;
  const capotBy = tricks[0] === 8 ? 0 : tricks[1] === 8 ? 1 : null;
  const made = [...points];
  if (capotBy !== null) { made[capotBy] = rules.capotPoints; made[1 - capotBy] = 0; }
  const belote = belotes.map((n) => n * rules.belote);

  // 1. Le contrat est-il réussi ? On compare avec les vrais points, sans arrondi.
  let success;
  if (contract.capot) success = capotBy === att;
  else {
    const extra = rules.beloteCounts ? belote : [0, 0];
    success = points[att] + extra[att] >= contract.value;
    if (rules.mustBeatDefense) success &&= points[att] + extra[att] > points[def] + extra[def];
  }

  // 2. Points marqués par chaque équipe.
  const round = (n) => (rules.round ? Math.round(n / 10) * 10 : n);
  const mult = [1, rules.coincheMult, rules.surcoincheMult][contract.coinche];
  const withCards = rules.scoring === 'made+contract';
  const winner = success ? att : def;
  const score = [0, 0];

  if (contract.coinche || !success) {
    // Contrat chuté ou coinché : une seule équipe marque tout.
    const base = !withCards ? 0 : capotBy === winner ? rules.capotPoints : rules.failPoints;
    score[winner] = rules.coincheOn === 'all'
      ? (base + contract.value) * mult : base + contract.value * mult;
  } else {
    score[att] = (withCards ? round(made[att]) : 0) + contract.value;
    score[def] = withCards ? round(made[def]) : 0;
  }
  // La belote reste toujours à l'équipe qui la possède.
  score[0] += belote[0];
  score[1] += belote[1];
  return { success, score, points: made, belote, capotBy, mult };
}
