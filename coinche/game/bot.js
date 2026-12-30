// Robots : ils ne regardent que leur main et ce qui est posé sur la table.
import { SUITS, suitOf, rankOf, cardPoints, strength, winningIndex, fullDeck, isTrump } from './rules.js';

const has = (hand, card) => hand.includes(card);

/** Estime les points que la main peut rapporter avec cet atout. */
export function estimate(hand, trump) {
  const suits = SUITS.map((s) => hand.filter((c) => suitOf(c) === s));
  if (trump === 'SA') {
    let v = 0;
    for (const s of SUITS) if (has(hand, s + 'A')) v += 26 + (has(hand, s + '10') ? 17 : 0);
    return v;
  }
  if (trump === 'TA') {
    let v = 0;
    for (const s of SUITS) if (has(hand, s + 'J')) v += 27 + (has(hand, s + '9') ? 16 : 0);
    return v;
  }
  const t = hand.filter((c) => suitOf(c) === trump);
  if (t.length < 3 && !(t.length === 2 && has(hand, trump + 'J') && has(hand, trump + '9'))) return 0;
  const j = has(hand, trump + 'J'), n = has(hand, trump + '9');
  if (!j && !(n && t.length >= 4)) return 0;
  let v = (j ? 34 : 0) + (n ? 22 : 0) + (has(hand, trump + 'A') ? 12 : 0) + t.length * 8;
  if (has(hand, trump + 'K') && has(hand, trump + 'Q')) v += 18;
  suits.forEach((cards, i) => {
    if (SUITS[i] === trump) return;
    if (has(hand, SUITS[i] + 'A')) v += 16 + (has(hand, SUITS[i] + '10') ? 9 : 0);
    if (!cards.length) v += 6;
  });
  return v;
}

export function botBid(game, seat) {
  const o = game.bidOptions(seat);
  if (game.phase === 'surcoinche') return { type: 'pass' };
  const hand = game.hands[seat], c = game.contract;

  if (o.canCoinche && defense(hand, c.trump) + 70 >= 162 - c.value + 60 && c.value >= 100) return { type: 'coinche' };
  if (!o.canBid || !o.minValue) return { type: 'pass' };

  const mine = game.bids.some((b) => b.seat === seat && b.type === 'bid');
  if (c && c.team === seat % 2) {
    // Le partenaire tient le contrat : on ne le soutient qu'une fois.
    if (mine) return { type: 'pass' };
    const help = support(hand, c.trump);
    const value = c.value + Math.floor(help / 10) * 10;
    return help >= 10 && value <= 140 ? { type: 'bid', value: Math.max(value, o.minValue), trump: c.trump } : { type: 'pass' };
  }
  const best = o.trumps.map((t) => ({ t, v: estimate(hand, t) })).sort((a, b) => b.v - a.v)[0];
  const max = Math.min(160, Math.floor((best.v + 20) / 10) * 10);
  if (max < o.minValue) return { type: 'pass' };
  // On ouvre un peu sous son maximum pour laisser parler le partenaire.
  return { type: 'bid', value: c ? o.minValue : Math.max(80, max - 20), trump: best.t };
}

function support(hand, trump) {
  if (trump === 'SA') return SUITS.filter((s) => has(hand, s + 'A')).length * 10;
  if (trump === 'TA') return SUITS.filter((s) => has(hand, s + 'J')).length * 10;
  let v = 0;
  if (has(hand, trump + 'J')) v += 20;
  if (has(hand, trump + '9')) v += 10;
  for (const s of SUITS) if (s !== trump && has(hand, s + 'A')) v += 10;
  return v;
}

function defense(hand, trump) {
  if (trump === 'SA') return SUITS.filter((s) => has(hand, s + 'A')).length * 26;
  if (trump === 'TA') return SUITS.filter((s) => has(hand, s + 'J')).length * 26;
  let v = 0;
  if (has(hand, trump + 'J')) v += 30;
  if (has(hand, trump + '9') && hand.filter((c) => suitOf(c) === trump).length >= 2) v += 18;
  for (const s of SUITS) if (s !== trump && has(hand, s + 'A')) v += 13;
  return v;
}

export function botPlay(game, seat) {
  const legal = game.legal(seat);
  if (legal.length === 1) return legal[0];
  const { trump } = game.contract, trick = game.trick, hand = game.hands[seat];
  const gone = new Set([...game.played.map((p) => p.card), ...hand]);
  const outside = fullDeck().filter((c) => !gone.has(c)); // cartes encore chez les autres
  const pts = (c) => cardPoints(c, trump);
  const master = (c) => !outside.some((o) => suitOf(o) === suitOf(c) && strength(o, trump) > strength(c, trump));
  // À points égaux, on garde ses atouts.
  const cheap = (cards) => [...cards].sort((a, b) => cost(a) - cost(b))[0];
  const cost = (c) => pts(c) + (isTrump(c, trump) && trump !== 'TA' ? 12 : 0) + strength(c, trump) / 10;
  const rich = (cards) => [...cards].sort((a, b) => pts(b) - pts(a))[0];

  if (!trick.length) {
    const attacking = game.contract.team === seat % 2;
    const trumpsOut = outside.filter((c) => suitOf(c) === trump).length;
    const trumps = legal.filter((c) => suitOf(c) === trump);
    if (attacking && trumps.length && trumpsOut) {
      const top = trumps.filter(master);
      if (top.length) return rich(top);
      if (seat === game.contract.seat && trumps.length >= 3) return cheap(trumps);
    }
    const masters = legal.filter((c) => master(c) && suitOf(c) !== trump);
    if (masters.length) return rich(masters);
    const plain = legal.filter((c) => suitOf(c) !== trump);
    return cheap(plain.length ? plain : legal);
  }

  const lead = trick[winningIndex(trick, trump)];
  const last = trick.length === 3;
  const beats = (c) => winningIndex([...trick, { seat, card: c }], trump) === trick.length;
  const holds = (c) => last || (master(c) && (isTrump(c, trump) || !outside.some((o) => suitOf(o) === trump)));

  if (lead.seat % 2 === seat % 2) {
    const safe = last || (master(lead.card) && (isTrump(lead.card, trump) || suitOf(lead.card) === suitOf(trick[0].card)));
    if (safe) {
      const give = legal.filter((c) => !isTrump(c, trump) && !(rankOf(c) === 'A' && suitOf(c) !== suitOf(trick[0].card)));
      return rich(give.length ? give : legal);
    }
    return cheap(legal);
  }
  const winners = legal.filter(beats);
  const sure = winners.filter(holds);
  if (sure.length) return last ? [...sure].sort((a, b) => (isTrump(a, trump) - isTrump(b, trump)) || pts(b) - pts(a))[0] : cheap(sure);
  if (winners.length && suitOf(winners[0]) === trump) return cheap(winners);
  const asMaster = winners.filter(master);
  if (asMaster.length) return cheap(asMaster);
  return cheap(legal);
}
