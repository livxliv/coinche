// Déroulement d'une partie : donne, enchères, plis, scores. Aucun réseau ici.
import { randomInt } from 'node:crypto';
import {
  SUITS, RANKS, fullDeck, suitOf, rankOf, cardPoints, legalCards, winningIndex, scoreDeal, LAST_TRICK,
} from './rules.js';

const next = (seat) => (seat + 1) % 4;
const team = (seat) => seat % 2;
const oops = (msg) => { throw new Error(msg); };

export function shuffled(cards, rnd = randomInt) {
  const a = [...cards];
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export class Game {
  constructor(rules, { dealer, rnd } = {}) {
    this.rules = rules;
    this.rnd = rnd ?? randomInt;
    this.dealer = dealer ?? this.rnd(4);
    this.scores = [0, 0];
    this.history = [];
    this.winner = null;
    this.deal();
  }

  deal() {
    const deck = shuffled(fullDeck(), this.rnd);
    this.hands = [0, 1, 2, 3].map((i) => deck.slice(i * 8, i * 8 + 8));
    this.initialHands = this.hands.map((h) => [...h]);
    this.phase = 'bidding'; // bidding | surcoinche | play | trickEnd | dealEnd | over
    this.turn = next(this.dealer);
    this.bids = []; // { seat, type, value, trump }
    this.contract = null;
    this.passes = 0;
    this.trick = [];
    this.lastTrick = null;
    this.played = [];
    this.points = [0, 0];
    this.tricks = [0, 0];
    this.belotes = [0, 0];
    this.beloteCall = null;
    this.result = null;
  }

  /** Enchères possibles pour un joueur. */
  bidOptions(seat) {
    const c = this.contract;
    const o = { canBid: false, canPass: false, minValue: null, capot: false, trumps: [], canCoinche: false, canSurcoinche: false };
    if (this.phase === 'surcoinche') {
      o.canPass = o.canSurcoinche = this.turn === seat;
    } else if (this.phase === 'bidding') {
      // On peut coincher à la volée, sans attendre son tour.
      o.canCoinche = !!c && team(seat) !== c.team;
      if (this.turn === seat) {
        o.canPass = true;
        o.canBid = !c?.capot;
        const min = c ? c.value + 10 : 80;
        o.minValue = !c?.capot && min <= 180 ? min : null;
        o.capot = !c?.capot;
        o.trumps = [...SUITS, ...(this.rules.allowTA ? ['TA'] : []), ...(this.rules.allowSA ? ['SA'] : [])];
      }
    }
    return o;
  }

  bid(seat, action) {
    const o = this.bidOptions(seat);
    switch (action?.type) {
      case 'pass':
        if (!o.canPass) oops("Ce n'est pas ton tour.");
        this.bids.push({ seat, type: 'pass' });
        if (this.phase === 'surcoinche') {
          if (seat === this.contract.seat) this.turn = (seat + 2) % 4;
          else this.startPlay();
          return;
        }
        this.passes++;
        if (this.contract && this.passes === 3) return this.startPlay();
        if (!this.contract && this.passes === 4) { this.dealer = next(this.dealer); return this.deal(); }
        this.turn = next(seat);
        return;
      case 'bid': {
        const capot = action.capot === true;
        const value = capot ? this.rules.capotContract : action.value;
        if (!o.canBid) oops("Tu ne peux pas annoncer maintenant.");
        if (!o.trumps.includes(action.trump)) oops('Atout non autorisé.');
        if (!capot && !(o.minValue && Number.isInteger(value) && value % 10 === 0 && value >= o.minValue && value <= 180)) {
          oops("Annonce trop basse ou invalide.");
        }
        this.contract = { seat, team: team(seat), value, trump: action.trump, capot, coinche: 0 };
        this.bids.push({ seat, type: 'bid', value, trump: action.trump, capot });
        this.passes = 0;
        this.turn = next(seat);
        return;
      }
      case 'coinche':
        if (!o.canCoinche) oops('Tu ne peux pas coincher maintenant.');
        this.contract.coinche = 1;
        this.bids.push({ seat, type: 'coinche' });
        this.phase = 'surcoinche';
        this.turn = this.contract.seat;
        return;
      case 'surcoinche':
        if (!o.canSurcoinche) oops('Tu ne peux pas surcoincher maintenant.');
        this.contract.coinche = 2;
        this.bids.push({ seat, type: 'surcoinche' });
        return this.startPlay();
      default: oops('Annonce inconnue.');
    }
  }

  startPlay() {
    this.phase = 'play';
    this.turn = next(this.dealer);
  }

  legal(seat) {
    if (this.phase !== 'play' || this.turn !== seat) return [];
    return legalCards(this.hands[seat], this.trick, this.contract.trump, seat);
  }

  play(seat, card) {
    if (this.phase !== 'play' || this.turn !== seat) oops("Ce n'est pas ton tour.");
    if (!this.legal(seat).includes(card)) oops("Tu ne peux pas jouer cette carte.");
    this.hands[seat] = this.hands[seat].filter((c) => c !== card);
    this.trick.push({ seat, card });
    this.played.push({ seat, card });
    this.checkBelote(seat, card);
    if (this.trick.length === 4) this.phase = 'trickEnd';
    else this.turn = next(seat);
  }

  checkBelote(seat, card) {
    this.beloteCall = null;
    const { trump } = this.contract, r = rankOf(card), s = suitOf(card);
    if (r !== 'K' && r !== 'Q') return;
    if (trump === 'TA' ? !this.rules.beloteTA : s !== trump) return;
    const other = s + (r === 'K' ? 'Q' : 'K');
    if (!this.initialHands[seat].includes(other)) return;
    if (this.hands[seat].includes(other)) {
      this.belotes[team(seat)]++;
      this.beloteCall = { seat, word: 'Belote' };
    } else this.beloteCall = { seat, word: 'Rebelote' };
  }

  /** Ramasse le pli terminé. */
  collect() {
    if (this.phase !== 'trickEnd') return;
    const { trump } = this.contract;
    const w = this.trick[winningIndex(this.trick, trump)].seat;
    const last = this.hands.every((h) => !h.length);
    this.points[team(w)] += this.trick.reduce((n, p) => n + cardPoints(p.card, trump), 0) + (last ? LAST_TRICK : 0);
    this.tricks[team(w)]++;
    this.lastTrick = { cards: this.trick, winner: w };
    this.trick = [];
    this.beloteCall = null;
    this.turn = w;
    this.phase = 'play';
    if (last) this.finishDeal();
  }

  finishDeal() {
    this.result = { ...scoreDeal(this, this.rules), contract: this.contract };
    this.scores = this.scores.map((s, i) => s + this.result.score[i]);
    this.history.push({ contract: this.contract, success: this.result.success, score: this.result.score, total: [...this.scores] });
    const [a, b] = this.scores;
    if (Math.max(a, b) >= this.rules.target && a !== b) {
      this.phase = 'over';
      this.winner = a > b ? 0 : 1;
    } else this.phase = 'dealEnd';
  }

  nextDeal() {
    if (this.phase !== 'dealEnd') return;
    this.dealer = next(this.dealer);
    this.deal();
  }

  /** Ce qu'un joueur a le droit de voir : jamais la main des autres. */
  view(seat) {
    const hand = sortHand(this.hands[seat], this.contract?.trump);
    return {
      phase: this.phase, turn: this.turn, dealer: this.dealer, hand,
      counts: this.hands.map((h) => h.length), legal: this.legal(seat),
      bids: this.bids, options: this.bidOptions(seat), contract: this.contract,
      trick: this.trick, lastTrick: this.lastTrick, tricks: this.tricks,
      trickWinner: this.phase === 'trickEnd' ? this.trick[winningIndex(this.trick, this.contract.trump)].seat : null,
      beloteCall: this.beloteCall, scores: this.scores, history: this.history,
      result: this.result, winner: this.winner,
    };
  }
}

/** Range la main par couleur, en alternant rouge et noir, atout à gauche. */
export function sortHand(hand, trump) {
  const present = SUITS.filter((s) => hand.some((c) => suitOf(c) === s));
  const black = present.filter((s) => 'SC'.includes(s)), red = present.filter((s) => 'HD'.includes(s));
  const [a, b] = black.length >= red.length ? [black, red] : [red, black];
  let order = [a[0], b[0], a[1], b[1]].filter(Boolean);
  if (order.includes(trump)) order = [trump, ...order.filter((s) => s !== trump)];
  const ranks = (s) => (trump === 'TA' || trump === s ? ['7', '8', 'Q', 'K', '10', 'A', '9', 'J'] : RANKS);
  return order.flatMap((s) => hand.filter((c) => suitOf(c) === s)
    .sort((x, y) => ranks(s).indexOf(rankOf(y)) - ranks(s).indexOf(rankOf(x))));
}
