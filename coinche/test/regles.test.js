import test from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { VALUES, DEFAULT_RULES, cleanRules, legalCards, winningIndex, scoreDeal, cardPoints, fullDeck } from '../game/rules.js';
import { Game } from '../game/engine.js';
import { botBid, botPlay } from '../game/bot.js';

const R = (o) => cleanRules({ ...DEFAULT_RULES, ...o });
const T = (...cards) => cards.map((card, seat) => ({ seat, card }));
const deal = (value, pts, o = {}) => ({
  contract: { team: 0, value, trump: 'H', capot: false, coinche: 0, ...o.contract },
  points: [pts, 162 - pts], tricks: o.tricks ?? [5, 3], belotes: o.belotes ?? [0, 0],
});

test('chaque barème totalise 152 points', () => {
  for (const trump of ['S', 'H', 'D', 'C', 'TA', 'SA']) {
    assert.equal(fullDeck().reduce((n, c) => n + cardPoints(c, trump), 0), 152, trump);
  }
});

test('qui remporte le pli', () => {
  assert.equal(winningIndex(T('SA', 'S10', 'H7', 'S7'), 'H'), 2);
  assert.equal(winningIndex(T('HA', 'H9', 'HJ', 'H7'), 'H'), 2);
  assert.equal(winningIndex(T('S7', 'DA', 'S8', 'CA'), 'SA'), 2);
  assert.equal(winningIndex(T('SA', 'S9', 'HJ', 'SJ'), 'TA'), 3);
});

test('cartes autorisées', () => {
  const L = (hand, trick, trump, seat) => legalCards(hand, trick, trump, seat).sort();
  assert.deepEqual(L(['S7', 'SA', 'HJ'], T('S10'), 'H', 1), ['S7', 'SA'], 'fournir');
  assert.deepEqual(L(['D7', 'H7', 'HJ'], T('S10'), 'H', 1), ['H7', 'HJ'], 'couper');
  assert.deepEqual(L(['D7', 'H7', 'HJ'], T('S10', 'H9'), 'H', 2), ['HJ'], 'surcouper');
  assert.deepEqual(L(['D7', 'H7'], T('S10', 'HJ'), 'H', 2), ['H7'], 'sous-couper si on ne peut pas monter');
  assert.deepEqual(L(['D7', 'H7'], T('SA', 'S7'), 'H', 2), ['D7', 'H7'], 'partenaire maître : libre');
  assert.deepEqual(L(['H7', 'HJ', 'SA'], T('H9'), 'H', 1), ['HJ'], "monter à l'atout");
  assert.deepEqual(L(['S7', 'SJ', 'HJ'], T('S9'), 'TA', 1), ['SJ'], 'monter à tout atout');
  assert.deepEqual(L(['S7', 'SA'], T('S10'), 'SA', 1), ['S7', 'SA'], 'sans atout');
});

test('comptage : les différentes règles', () => {
  const s = (d, o) => scoreDeal(d, R(o)).score;
  assert.deepEqual(s(deal(100, 112)), [210, 50]);
  assert.deepEqual(s(deal(100, 112), { round: false }), [212, 50]);
  assert.deepEqual(s(deal(100, 112), { scoring: 'contract' }), [100, 0]);
  assert.deepEqual(s(deal(100, 90)), [0, 260], 'chute');
  assert.deepEqual(s(deal(100, 90, { belotes: [1, 0] })), [210, 70], 'la belote sauve le contrat');
  assert.deepEqual(s(deal(100, 90, { belotes: [1, 0] }), { beloteCounts: false }), [20, 260]);
  assert.deepEqual(s(deal(80, 81)), [160, 80], '80 suffit par défaut');
  assert.deepEqual(s(deal(80, 80), { mustBeatDefense: true }), [0, 240]);
  assert.deepEqual(s(deal(100, 112, { contract: { coinche: 1 } })), [520, 0]);
  assert.deepEqual(s(deal(100, 112, { contract: { coinche: 1 } }), { coincheOn: 'contract' }), [360, 0]);
  assert.deepEqual(s(deal(100, 60, { contract: { coinche: 2 } })), [0, 1040]);
  assert.deepEqual(s(deal(100, 162, { tricks: [8, 0] })), [350, 0], 'capot non annoncé');
  assert.deepEqual(s(deal(250, 162, { tricks: [8, 0], contract: { capot: true } })), [500, 0]);
  assert.deepEqual(s(deal(250, 150, { tricks: [7, 1], contract: { capot: true } })), [0, 410]);
});

test('les règles envoyées par un client sont filtrées', () => {
  const r = cleanRules({ target: -5, coincheMult: 3, scoring: 'x', evil: 1 });
  assert.equal(r.target, 1000); assert.equal(r.coincheMult, 3); assert.equal(r.scoring, 'made+contract'); assert.ok(!('evil' in r));
});

test('enchères : passes, coinche à la volée, surcoinche', () => {
  const g = new Game(R(), { dealer: 3 });
  assert.throws(() => g.bid(1, { type: 'pass' }));
  assert.throws(() => g.bid(0, { type: 'bid', value: 70, trump: 'H' }));
  assert.throws(() => g.bid(0, { type: 'bid', value: 85, trump: 'H' }));
  g.bid(0, { type: 'bid', value: 80, trump: 'H' });
  assert.throws(() => g.bid(1, { type: 'bid', value: 80, trump: 'S' }));
  assert.throws(() => g.bid(2, { type: 'coinche' }), 'pas contre son partenaire');
  g.bid(3, { type: 'coinche' });
  assert.equal(g.phase, 'surcoinche');
  g.bid(0, { type: 'pass' }); g.bid(2, { type: 'surcoinche' });
  assert.equal(g.phase, 'play'); assert.equal(g.contract.coinche, 2); assert.equal(g.turn, 0);

  const h = new Game(R(), { dealer: 3 });
  for (const s of [0, 1, 2, 3]) h.bid(s, { type: 'pass' });
  assert.equal(h.phase, 'bidding'); assert.equal(h.dealer, 0); assert.equal(h.turn, 1);
});

test("un joueur ne voit jamais la main d'un autre", () => {
  const g = new Game(R());
  const seen = JSON.stringify({ ...g.view(0), options: null }); // « SA » y désigne aussi sans atout
  for (const s of [1, 2, 3]) for (const c of g.hands[s]) assert.ok(!seen.includes(`"${c}"`));
});

test('400 parties complètes entre robots', () => {
  let deals = 0, ok = 0, coinches = 0, passed = 0;
  for (let n = 0; n < 400; n++) {
    const g = new Game(R({ allowTA: n % 2 === 0, allowSA: n % 3 === 0, beloteTA: n % 5 === 0 }));
    let guard = 0;
    while (g.phase !== 'over') {
      assert.ok(guard++ < 20000);
      if (g.phase === 'bidding' || g.phase === 'surcoinche') {
        const b = g.bids.length; g.bid(g.turn, botBid(g, g.turn)); if (b === 3 && !g.bids.length) passed++;
      } else if (g.phase === 'play') g.play(g.turn, botPlay(g, g.turn));
      else if (g.phase === 'trickEnd') g.collect();
      else {
        assert.equal(g.points[0] + g.points[1], 162);
        assert.equal(g.tricks[0] + g.tricks[1], 8);
        g.nextDeal();
      }
    }
    deals += g.history.length; ok += g.history.filter((h) => h.success).length;
    coinches += g.history.filter((h) => h.contract.coinche).length;
  }
  const rate = ok / deals;
  console.log(`contrats réussis ${(rate * 100).toFixed(0)} %, coinches ${(coinches / deals * 100).toFixed(1)} %, donnes par partie ${(deals / 400).toFixed(1)}, donnes passées ${passed}/${deals + passed}`);
  assert.ok(rate > 0.5 && rate < 0.9);
});
