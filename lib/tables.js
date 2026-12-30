// Tables de jeu : places, robots, minuteries, mises. Toute la partie vit sur le serveur.
import { randomInt, randomUUID } from 'node:crypto';
import { Game } from '../game/engine.js';
import { botBid, botPlay } from '../game/bot.js';
import { cleanRules } from '../game/rules.js';
import { UserError } from './users.js';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const BOTS = ['Marcel', 'Josette', 'Raymond', 'Huguette'];

/** Qui gagne quoi : le pot va aux humains de l'équipe gagnante, à parts égales. */
export function payouts(players, winner, stake) {
  const winners = players.filter((p) => p.seat % 2 === winner);
  const pot = stake * players.length;
  return Object.fromEntries(winners.map((p) => [p.id, Math.floor(pot / winners.length)]));
}

export class Tables {
  /** send(userId, message) ; onTokens(userIds) quand des soldes changent */
  constructor({ users, config, send, onTokens, onList }) {
    Object.assign(this, { users, config, send, onTokens, onList });
    this.tables = new Map();
    this.where = new Map(); // userId -> code
    this.online = new Set();
  }

  list() {
    return [...this.tables.values()].map((t) => ({
      code: t.code, stake: t.stake, target: t.rules.target, playing: !!t.game,
      seats: t.seats.map((s) => s?.name ?? null),
    }));
  }
  tableOf(userId) { return this.tables.get(this.where.get(userId)); }

  create(user, { stake, rules } = {}) {
    if (this.tableOf(user.id)) throw new UserError('Quitte d’abord ta table actuelle.');
    if (!this.config.misesProposees.includes(stake)) throw new UserError('Cette mise n’est pas proposée.');
    if (user.tokens < stake) throw new UserError('Tu n’as pas assez de jetons pour cette mise.');
    let code;
    do code = Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join(''); while (this.tables.has(code));
    const t = {
      code, stake, rules: cleanRules(rules), host: user.id, seats: [null, null, null, null],
      game: null, gameId: null, payout: null, busy: false, timer: null, deadline: null, abandon: null, ready: new Set(),
    };
    this.tables.set(code, t);
    this.sit(user, t, 0);
  }

  join(user, code, seat) {
    const t = this.tables.get(String(code ?? '').toUpperCase().trim());
    if (!t) throw new UserError('Aucune table ne porte ce code.');
    const current = this.tableOf(user.id);
    if (current === t) {
      const s = t.seats.find((x) => x?.id === user.id);
      if (s.left) { s.left = false; this.checkAbandon(t); this.schedule(t); }
      if (!t.game && !t.busy && Number.isInteger(seat)) return this.move(user, t, seat);
      return this.push(t);
    }
    if (current) throw new UserError('Quitte d’abord ta table actuelle.');
    if (t.game || t.busy) throw new UserError('La partie a déjà commencé.');
    if (user.tokens < t.stake) throw new UserError('Tu n’as pas assez de jetons pour cette mise.');
    const free = [0, 2, 1, 3].filter((i) => !t.seats[i]);
    if (!free.length) throw new UserError('Cette table est complète.');
    this.sit(user, t, free.includes(seat) ? seat : free[0]);
  }

  sit(user, t, seat) {
    t.seats[seat] = { id: user.id, name: user.name, left: false, awaySince: null };
    this.where.set(user.id, t.code);
    this.push(t); this.onList();
  }
  move(user, t, seat) {
    if (seat < 0 || seat > 3 || t.seats[seat]) throw new UserError('Cette place est prise.');
    const from = t.seats.findIndex((s) => s?.id === user.id);
    t.seats[seat] = t.seats[from]; t.seats[from] = null;
    this.push(t); this.onList();
  }

  async leave(user) {
    const t = this.tableOf(user.id);
    if (!t) return;
    if (t.busy) throw new UserError('Un instant, la partie se prépare.');
    const i = t.seats.findIndex((s) => s?.id === user.id);
    if (t.game && t.game.phase !== 'over') {
      // En pleine partie, un robot joue pour lui et il peut revenir.
      t.seats[i].left = true;
      if (t.seats.every((s) => !s.id || s.left)) return this.cancel(t);
      this.send(user.id, { type: 'left', resume: t.code });
      this.checkAbandon(t); this.schedule(t); this.push(t);
      return;
    }
    this.remove(t, i);
  }

  remove(t, i) {
    const s = t.seats[i];
    this.where.delete(s.id);
    t.seats[i] = t.game ? { id: null, name: BOTS[i], left: false } : null;
    this.send(s.id, { type: 'left' });
    const human = t.seats.find((x) => x?.id);
    if (!human) this.destroy(t);
    else { if (t.host === s.id) t.host = human.id; this.push(t); }
    this.onList();
  }
  destroy(t) {
    clearTimeout(t.timer); clearTimeout(t.abandon);
    for (const s of t.seats) if (s?.id && this.where.get(s.id) === t.code) { this.where.delete(s.id); this.send(s.id, { type: 'left' }); }
    this.tables.delete(t.code);
  }
  async cancel(t) {
    clearTimeout(t.timer);
    const ids = t.staked ?? [];
    t.staked = null;
    this.destroy(t); this.onList();
    if (ids.length) {
      await this.users.settle(t.gameId, Object.fromEntries(ids.map((id) => [id, t.stake])));
      this.onTokens(ids);
    }
  }

  async start(user) {
    const t = this.tableOf(user.id);
    if (!t || t.host !== user.id) throw new UserError('Seul le créateur de la table peut lancer la partie.');
    if (t.busy || t.game) return;
    const players = t.seats.map((s, seat) => s && { id: s.id, seat }).filter(Boolean);
    // La mise n'est en jeu que s'il y a au moins un humain dans chaque équipe.
    const bet = t.stake > 0 && [0, 1].every((k) => players.some((p) => p.seat % 2 === k));
    t.gameId = randomUUID();
    t.busy = true;
    try {
      if (bet) await this.users.takeStakes(t.gameId, players.map((p) => p.id), t.stake);
    } finally { t.busy = false; }
    t.staked = bet ? players.map((p) => p.id) : null;
    t.players = players;
    t.seats = t.seats.map((s, i) => s ?? { id: null, name: BOTS[i], left: false });
    t.payout = null;
    t.ready.clear();
    t.game = new Game(t.rules);
    if (bet) this.onTokens(t.staked);
    this.schedule(t); this.push(t); this.onList();
    this.checkAbandon(t);
  }

  act(user, msg) {
    const t = this.tableOf(user.id);
    if (!t?.game) throw new UserError('Aucune partie en cours.');
    const seat = t.seats.findIndex((s) => s.id === user.id);
    if (msg.type === 'next') {
      if (t.game.phase !== 'dealEnd') return;
      t.ready.add(user.id);
      if (this.everyoneReady(t)) this.advance(t); else this.push(t);
      return;
    }
    try {
      if (msg.type === 'bid') t.game.bid(seat, msg.action);
      else t.game.play(seat, msg.card);
    } catch (e) { throw new UserError(e.message); }
    this.schedule(t); this.push(t);
  }
  everyoneReady(t) {
    return t.seats.every((s) => !s.id || this.isBot(s) || t.ready.has(s.id));
  }
  advance(t) { t.ready.clear(); t.game.nextDeal(); this.schedule(t); this.push(t); }

  again(user) {
    const t = this.tableOf(user.id);
    if (!t?.game || t.game.phase !== 'over' || t.busy) return;
    t.game = null; t.payout = null;
    t.seats = t.seats.map((s) => (s.id ? s : null));
    this.push(t); this.onList();
  }

  isBot(s) { return !s.id || s.left || (s.awaySince && Date.now() - s.awaySince >= this.config.delaiAbsent); }

  /** Programme la prochaine action automatique : robot, fin de pli, temps écoulé. */
  schedule(t) {
    clearTimeout(t.timer);
    t.deadline = null;
    const g = t.game;
    if (!g) return;
    const after = (ms, fn) => {
      t.timer = setTimeout(() => {
        try { fn(); } catch (e) { console.error('Table', t.code, e); return; }
        this.schedule(t); this.push(t);
      }, ms);
    };
    if (g.phase === 'over') return void this.finish(t);
    if (this.isEmpty(t)) return; // pause : plus personne ne regarde
    if (g.phase === 'trickEnd') return after(this.config.delaiFinDePli, () => g.collect());
    if (g.phase === 'dealEnd') {
      return after(this.everyoneReady(t) ? 5000 : 30_000, () => { t.ready.clear(); g.nextDeal(); });
    }
    const s = t.seats[g.turn];
    const auto = () => (g.phase === 'play' ? g.play(g.turn, botPlay(g, g.turn)) : g.bid(g.turn, botBid(g, g.turn)));
    if (this.isBot(s)) return after(this.config.delaiRobot, auto);
    const waits = [];
    if (s.awaySince) waits.push(s.awaySince + this.config.delaiAbsent - Date.now());
    if (t.rules.turnSeconds) waits.push(t.rules.turnSeconds * 1000);
    if (!waits.length) return;
    const ms = Math.max(0, Math.min(...waits));
    t.deadline = Date.now() + ms;
    // Temps écoulé : on passe aux enchères, on joue une carte sinon.
    after(ms, () => (g.phase === 'play' ? auto() : g.bid(g.turn, { type: 'pass' })));
  }

  async finish(t) {
    if (t.payout || t.busy) return;
    const staked = t.staked;
    t.staked = null;
    if (!staked) {
      t.payout = { gains: {}, stake: 0 };
      this.push(t);
      return this.removeLeft(t);
    }
    const gains = payouts(t.players, t.game.winner, t.stake);
    t.busy = true;
    try {
      await this.users.settle(t.gameId, gains);
      t.payout = { gains, stake: t.stake };
    } catch (e) {
      // Les mises restent enregistrées : elles seront rendues au prochain démarrage.
      console.error('Paiement impossible', t.gameId, e);
      t.payout = { gains: {}, stake: t.stake, failed: true };
    } finally { t.busy = false; }
    this.onTokens(staked);
    this.push(t);
    this.removeLeft(t);
  }
  removeLeft(t) {
    for (let i = 0; i < 4; i++) if (this.tables.has(t.code) && t.seats[i].id && t.seats[i].left) this.remove(t, i);
  }

  setOnline(userId, on) {
    if (on) this.online.add(userId); else this.online.delete(userId);
    const t = this.tableOf(userId);
    if (!t) return;
    const s = t.seats.find((x) => x?.id === userId);
    s.awaySince = on ? null : Date.now();
    this.checkAbandon(t);
    if (t.game && t.game.phase !== 'over' && t.game.phase !== 'trickEnd' && t.game.phase !== 'dealEnd'
      && t.seats[t.game.turn] === s) this.schedule(t);
    this.push(t);
  }
  isEmpty(t) { return !t.seats.some((x) => x?.id && !x.left && this.online.has(x.id)); }
  /** Plus aucun humain présent : partie en pause, puis annulée si personne ne revient. */
  checkAbandon(t) {
    clearTimeout(t.abandon);
    if (this.closed || !this.isEmpty(t)) return;
    if (t.game?.phase !== 'over') { clearTimeout(t.timer); t.deadline = null; }
    t.abandon = setTimeout(() => this.cancel(t).catch((e) => console.error(e)), this.config.delaiAbandon);
  }
  /** Reprend une partie mise en pause quand un joueur revient. */
  resume(userId) {
    const t = this.tableOf(userId);
    if (t?.game && t.game.phase !== 'over') { this.schedule(t); this.push(t); }
  }

  push(t) {
    if (!this.tables.has(t.code)) return;
    t.seats.forEach((s, seat) => {
      if (s?.id && !s.left) this.send(s.id, { type: 'table', table: this.view(t, seat) });
    });
  }
  view(t, seat) {
    return {
      code: t.code, stake: t.stake, rules: t.rules, me: seat, host: t.host === t.seats[seat].id,
      seats: t.seats.map((s) => s && {
        name: s.name, bot: !s.id, away: !!s.id && (s.left || !!s.awaySince), host: s.id === t.host,
        ready: t.ready.has(s.id), gain: t.payout?.gains[s.id] ?? 0,
      }),
      bet: !!t.staked || !!t.payout?.stake, payout: t.payout && { stake: t.payout.stake, failed: !!t.payout.failed },
      msLeft: t.deadline ? Math.max(0, t.deadline - Date.now()) : null,
      game: t.game?.view(seat) ?? null,
    };
  }
}
