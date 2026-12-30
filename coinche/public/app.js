// Interface du jeu. Le serveur décide de tout : ici on affiche et on envoie des demandes.
const $app = document.getElementById('app');
const S = { conf: null, me: null, list: [], table: null, resume: null, ws: null, lost: false, bid: null, prevTrick: 0, spinning: false, angle: 0 };
const invited = new URLSearchParams(location.search).get('table');

// ---------- Outils ----------
/** h('button.btn', { onclick }, 'Texte') : les textes ne sont jamais interprétés comme du HTML. */
function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += ` ${v}`;
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
function svg(html) { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstElementChild; }
const fmt = (n) => n.toLocaleString('fr-FR');
const plural = (n) => `${fmt(n)} ${n > 1 ? 'jetons' : 'jeton'}`;
const chips = (n) => h('span.chips.num', { 'aria-label': plural(n) }, h('span.chip'), fmt(n));
const SUIT = { S: 'pique', H: 'cœur', D: 'carreau', C: 'trèfle' };
const RANK = { J: 'V', Q: 'D', K: 'R' };
const RANK_NAME = { J: 'valet', Q: 'dame', K: 'roi', A: 'as' };
const icon = (s) => svg(`<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#s-${s}"/></svg>`);
const suit = (s) => h('span.suit', { role: 'img', 'aria-label': SUIT[s], style: { '--c': `var(--suit-${s})` } }, icon(s));
const trumpLabel = (t) => (t === 'TA' ? 'tout atout' : t === 'SA' ? 'sans atout' : suit(t));
const bidLabel = (b) => [b.capot ? 'Capot' : String(b.value), ' ', trumpLabel(b.trump)];

function card(c, { tag = 'div', cls = '', ...props } = {}) {
  const s = c[0], r = c.slice(1), face = 'JQK'.includes(r);
  return h(`${tag}.card`, {
    class: `${face ? 'face' : ''} ${cls}`, role: tag === 'div' ? 'img' : undefined,
    'aria-label': `${RANK_NAME[r] ?? r} de ${SUIT[s]}`, style: { '--c': `var(--suit-${s})` }, ...props,
  }, h('span.corner', null, RANK[r] ?? r, icon(s)), h('span.pip', null, icon(s), face && h('b', null, RANK[r])));
}

let toastTimer;
function toast(msg) {
  clearTimeout(toastTimer);
  document.getElementById('toast').replaceChildren(h('div', null, msg));
  toastTimer = setTimeout(() => document.getElementById('toast').replaceChildren(), 4000);
}
async function post(path, body = {}) {
  let r, j;
  try {
    r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    j = await r.json();
  } catch { throw new Error('Le serveur ne répond pas. Vérifie ta connexion.'); }
  if (!r.ok) throw new Error(j.error);
  return j;
}
const send = (msg) => { if (S.ws?.readyState === 1) S.ws.send(JSON.stringify(msg)); else toast('Reconnexion en cours...'); };

function theme() {
  const s = S.me?.settings ?? {}, d = document.documentElement.dataset;
  d.felt = s.felt ?? 'petrole'; d.back = s.back ?? 'losanges'; d.suits = s.suits ?? 'deux'; d.size = s.size ?? 'normale';
}

// ---------- Connexion ----------
let retry = 0;
function connect() {
  const ws = S.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  let first = true;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (first) { first = false; retry = 0; S.lost = false; }
    if (m.type === 'list') S.list = m.list;
    if (m.type === 'me') { S.me = m.me; }
    if (m.type === 'error') { toast(m.message); return; }
    if (m.type === 'left') {
      S.table = null; S.resume = m.resume ?? null;
      if (invited && !S.usedInvite) { S.usedInvite = true; history.replaceState(null, '', '/'); if (!m.resume) send({ type: 'join', code: invited }); }
    }
    if (m.type === 'table') { S.table = m.table; S.tableAt = performance.now(); S.resume = null; S.usedInvite = true; }
    render();
  };
  ws.onclose = async () => {
    if (S.ws !== ws || !S.me) return;
    S.lost = true; render();
    setTimeout(async () => {
      if (S.ws !== ws) return;
      try {
        const { me } = await (await fetch('/api/me')).json();
        if (!me) { S.me = null; S.table = null; S.lost = false; return render(); }
      } catch { /* serveur injoignable : on réessaie */ }
      connect();
    }, Math.min(8000, 500 * 2 ** retry++));
  };
}
setInterval(() => { if (S.ws?.readyState === 1) S.ws.send('{"type":"ping"}'); }, 60_000);

// ---------- Accueil ----------
let mode = invited ? 'register' : 'login';
function welcome() {
  const err = h('p.error', { role: 'alert' });
  const reg = mode === 'register';
  const go = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button.btn'); btn.disabled = true; err.textContent = '';
    try {
      const f = Object.fromEntries(new FormData(e.target));
      S.me = (await post(reg ? '/api/register' : '/api/login', f)).me;
      theme(); connect(); render();
    } catch (x) { err.textContent = x.message; btn.disabled = false; }
  };
  return h('main.welcome', null,
    h('div', null,
      h('div.fan', { 'aria-hidden': 'true' }, ['SJ', 'HJ', 'CJ', 'DJ'].map((c) => card(c))),
      h('h1', null, S.conf.nom),
      h('p.lead', null, 'Installe-toi à la table, tes amis arrivent. Et s’il manque quelqu’un, un robot prend les cartes.')),
    h('form.sheet', { onsubmit: go },
      h('h2', { style: { 'margin-bottom': '1.1rem' } }, reg ? 'Créer un compte' : 'Se connecter'),
      h('label.field', null, 'Nom d’utilisateur', h('input', { type: 'text', name: 'name', required: true, autocomplete: 'username', maxLength: 16, autocapitalize: 'none', spellcheck: 'false' })),
      h('label.field', null, 'Mot de passe', h('input', { type: 'password', name: 'password', required: true, autocomplete: reg ? 'new-password' : 'current-password', minLength: reg ? 8 : undefined }), reg && h('small', null, '8 caractères ou plus')),
      reg && S.conf.code && h('label.field', null, 'Code d’invitation', h('input', { type: 'text', name: 'code', required: true, autocomplete: 'off' }), h('small', null, 'Demande-le à la personne qui t’a invité.')),
      err,
      h('div.row.between', null,
        h('button.btn', { type: 'submit' }, reg ? 'Créer mon compte' : 'Me connecter'),
        h('button.link', { type: 'button', onclick: () => { mode = reg ? 'login' : 'register'; render(); } }, reg ? 'J’ai déjà un compte' : 'Créer un compte'))));
}

// ---------- Salon ----------
function topbar() {
  return h('header.topbar', null, h('h1', null, S.conf.nom),
    h('span', null, S.me.name), chips(S.me.tokens),
    h('button.link', { onclick: appearance }, 'Apparence'),
    h('button.link', { onclick: async () => { try { await post('/api/logout'); } catch (e) { return toast(e.message); } S.me = null; S.table = null; S.ws?.close(); mode = 'login'; theme(); render(); } }, 'Se déconnecter'));
}
function lobby() {
  const open = S.list.filter((t) => !t.playing);
  const playing = S.list.length - open.length;
  return h('div', null, topbar(), h('main.lobby', null,
    h('section', null,
      S.resume && h('div.resume.row.between', null, h('b', null, 'Ta partie continue sans toi, un robot joue tes cartes.'), h('button.btn.plain', { onclick: () => send({ type: 'join', code: S.resume }) }, 'Reprendre ma place')),
      h('h2', null, 'Tables ouvertes'),
      h('div.row', null,
        h('button.btn', { 'data-key': 'create', onclick: createDialog }, 'Créer une table'),
        h('form.codeform', { onsubmit: (e) => { e.preventDefault(); send({ type: 'join', code: e.target.code.value }); } },
          h('input', { type: 'text', name: 'code', 'data-key': 'code', placeholder: 'Code', 'aria-label': 'Code de la table', maxLength: 4, required: true, autocomplete: 'off' }),
          h('button.btn.plain', null, 'Rejoindre'))),
      open.length ? h('ul.tables', null, open.map((t) => {
        const names = t.seats.filter(Boolean);
        return h('li', null,
          h('div.who', null, h('b', null, `Table ${t.code}`), names.join(', ')),
          h('span', null, `En ${fmt(t.target)} points`),
          t.stake ? chips(t.stake) : h('span', null, 'Sans mise'),
          h('button.btn', { disabled: names.length === 4, onclick: () => send({ type: 'join', code: t.code }) }, names.length === 4 ? 'Complète' : 'S’asseoir'));
      })) : h('div.empty', null, 'Aucune table n’attend de joueurs. Crée la tienne, puis envoie le lien à tes amis.'),
      playing > 0 && h('p', null, playing === 1 ? '1 partie est en cours.' : `${playing} parties sont en cours.`)),
    wheel()));
}

function wheel() {
  const vals = S.conf.roue, n = vals.length, seg = 360 / n;
  const colors = ['#f2b632', '#fffdf6', '#c4222b', '#fffdf6'];
  const pt = (deg, r) => { const a = (deg - 90) * Math.PI / 180; return `${(100 + r * Math.cos(a)).toFixed(2)} ${(100 + r * Math.sin(a)).toFixed(2)}`; };
  const wedges = vals.map((v, i) => {
    let c = colors[i % 4]; if (i === n - 1 && c === colors[0]) c = colors[2];
    const mid = (i + .5) * seg;
    return `<path d="M100 100L${pt(i * seg, 92)}A92 92 0 0 1 ${pt((i + 1) * seg, 92)}Z" fill="${c}"/>
      <text x="100" y="26" transform="rotate(${mid} 100 100)" text-anchor="middle" font-size="${n > 14 ? 9 : 14}" font-weight="800" fill="${c === '#c4222b' ? '#fff' : '#1f2322'}">${Number(v)}</text>`;
  }).join('');
  const g = svg(`<svg viewBox="0 0 200 200" role="img" aria-label="Roue des jetons"><circle cx="100" cy="100" r="99" fill="#232b2a"/><g class="disc">${wedges}</g><circle cx="100" cy="100" r="17" fill="#232b2a"/><circle cx="100" cy="100" r="8" fill="#f2b632"/></svg>`);
  const disc = g.querySelector('.disc');
  disc.style.transform = `rotate(${S.angle}deg)`;
  const can = S.me.canSpin;
  const btn = h('button.btn', { disabled: !can, 'data-key': 'spin', onclick: async () => {
    if (S.spinning) return;
    S.spinning = true; btn.disabled = true;
    try {
      const r = await post('/api/spin');
      S.angle = 360 * 6 - (r.index + .5) * seg;
      disc.style.transform = `rotate(${S.angle}deg)`;
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTimeout(() => { S.spinning = false; S.angle %= 360; S.me = r.me; toast(`Tu gagnes ${plural(r.gain)} !`); render(); }, calm ? 200 : 4700);
    } catch (e) { S.spinning = false; toast(e.message); render(); }
  } }, can ? 'Tourner la roue' : 'Déjà tournée aujourd’hui');
  return h('section.wheelbox', null, h('h2', null, 'La roue du jour'),
    h('div.wheel', null, g, h('span.pointer')), btn,
    !can && h('p', { style: { 'margin-top': '.6rem' } }, 'Elle se recharge à minuit.'));
}

// ---------- Fenêtres ----------
function dialog(build) {
  const d = h('dialog', { onclose: () => d.remove() });
  d.append(...[build(d)].flat());
  document.body.append(d); d.showModal();
  return d;
}

const FIELDS = [
  ['Partie', [
    ['target', 'Score à atteindre', 100, 10000], ['turnSeconds', 'Secondes pour jouer', 0, 600, '0 = temps illimité'],
    ['allowTA', 'Tout atout autorisé'], ['allowSA', 'Sans atout autorisé'],
  ]],
  ['Contrat', [
    ['scoring', 'Contrat réussi', { 'made+contract': 'Points faits + contrat', contract: 'Contrat seul' }],
    ['failPoints', 'Points de base si le contrat chute', 0, 1000, 'S’ajoutent à la valeur du contrat'],
    ['round', 'Arrondir à la dizaine'], ['mustBeatDefense', 'L’attaque doit aussi dépasser la défense'],
  ]],
  ['Coinche', [
    ['coincheMult', 'Coinche : multiplier par', 1, 10], ['surcoincheMult', 'Surcoinche : multiplier par', 1, 20],
    ['coincheOn', 'Ce qui est multiplié', { all: 'Tout : points et contrat', contract: 'Le contrat seulement' }],
  ]],
  ['Capot et belote', [
    ['capotContract', 'Valeur du contrat capot', 190, 2000], ['capotPoints', 'Points marqués pour un capot', 0, 2000],
    ['belote', 'Points de la belote', 0, 200], ['beloteCounts', 'La belote aide à réussir le contrat'],
    ['beloteTA', 'Belote possible à tout atout'],
  ]],
];
function rulesForm(rules, disabled) {
  const box = h('fieldset', { disabled });
  for (const [title, fields] of FIELDS) {
    const inputs = [], checks = [];
    for (const [k, label, a, b, hint] of fields) {
      if (a === undefined) checks.push(h('label.check', null, h('input', { type: 'checkbox', name: k, checked: rules[k] }), label));
      else if (typeof a === 'object') inputs.push(h('label.field', null, label, h('select', { name: k }, Object.entries(a).map(([v, t]) => h('option', { value: v, selected: rules[k] === v }, t)))));
      else inputs.push(h('label.field', null, label, h('input', { type: 'number', name: k, min: String(a), max: String(b), step: '1', required: true, value: String(rules[k]), inputmode: 'numeric' }), hint && h('small', null, hint)));
    }
    box.append(h('h3', null, title), h('div.grid2', null, inputs), h('div.grid2', null, checks));
  }
  const read = () => {
    const out = {};
    for (const el of box.querySelectorAll('[name]')) out[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
    return out;
  };
  return { box, read };
}

function createDialog() {
  let presets = { ...(S.me.settings.presets ?? {}) }, chosen = '';
  dialog((d) => {
    const holder = h('div'); let form;
    const fill = (r) => { form = rulesForm({ ...S.conf.rules, ...r }); holder.replaceChildren(form.box); };
    fill({});
    const select = h('select', { onchange: (e) => { chosen = e.target.value; fill(presets[chosen] ?? {}); del.hidden = !chosen; } });
    const del = h('button.link', { type: 'button', hidden: true, onclick: () => save(() => { delete presets[chosen]; chosen = ''; }, 'Modèle supprimé.') }, 'Supprimer ce modèle');
    const options = () => { select.replaceChildren(h('option', { value: '' }, 'Règles classiques'), ...Object.keys(presets).map((n) => h('option', { value: n, selected: n === chosen }, n))); del.hidden = !chosen; };
    const save = async (change, msg) => {
      const old = { ...presets };
      try { change(); S.me = (await post('/api/settings', { presets })).me; presets = { ...S.me.settings.presets }; options(); toast(msg); } catch (e) { presets = old; toast(e.message); }
    };
    options();
    const name = h('input', { type: 'text', maxLength: 30, 'aria-label': 'Nom du modèle', placeholder: 'Nom, par ex. Règles de mamie' });
    const f = h('form', { onsubmit: (e) => {
      e.preventDefault();
      send({ type: 'create', stake: Number(new FormData(f).get('stake')), rules: form.read() }); d.close();
    } }, h('div.dlg', null,
      h('h2', null, 'Créer une table'),
      h('h3', null, 'Mise par joueur'),
      h('div.pick', null, S.conf.mises.map((m, i) => h('label', null,
        h('input', { type: 'radio', name: 'stake', value: String(m), checked: i === 0, disabled: m > S.me.tokens }),
        h('span.opt', { style: m > S.me.tokens ? { opacity: '.4' } : {} }, m ? chips(m) : 'Sans mise')))),
      h('p.soft', { style: { 'margin-top': '.6rem' } }, 'L’équipe gagnante se partage le pot. Contre des robots seulement, rien n’est misé.'),
      h('h3', null, 'Compte des points'),
      h('label.field', null, 'Partir de', select), del, holder,
      h('h3', null, 'Garder ces règles pour une prochaine fois'),
      h('div.row', { style: { 'flex-wrap': 'nowrap' } }, name, h('button.btn.plain', { type: 'button', onclick: () => {
        const n = name.value.trim(); if (!n) return name.focus();
        if (!f.reportValidity()) return;
        save(() => { presets[n] = form.read(); chosen = n; }, `Modèle « ${n} » enregistré.`);
      } }, 'Enregistrer'))),
    h('div.dlgfoot', null, h('button.btn.plain', { type: 'button', onclick: () => d.close() }, 'Annuler'), h('button.btn', null, 'Créer la table')));
    return f;
  });
}
function showRules() {
  dialog((d) => [h('div.dlg', null, h('h2', null, 'Règles de cette table'), rulesForm(S.table.rules, true).box),
    h('div.dlgfoot', null, h('button.btn', { onclick: () => d.close() }, 'Fermer'))]);
}
function appearance() {
  const opts = [
    ['felt', 'Tapis', { petrole: 'Pétrole', bordeaux: 'Bordeaux', billard: 'Billard', nuit: 'Nuit', ardoise: 'Ardoise' }, (v) => h('span', { 'data-felt': v }, h('span.sw', { style: { display: 'block' } }))],
    ['back', 'Dos des cartes', { losanges: 'Losanges', rayures: 'Rayures', pois: 'Pois', uni: 'Uni' }, (v) => h('span', { 'data-back': v }, h('span.card.back'))],
    ['suits', 'Couleurs des cartes', { deux: 'Rouge et noir', quatre: 'Quatre couleurs' }, (v) => h('span', { 'data-suits': v }, ['S', 'H', 'D', 'C'].map((s) => h('span.suit', { style: { '--c': v === 'deux' ? ('HD'.includes(s) ? '#c4222b' : '#1d2120') : { S: '#1d2120', H: '#c4222b', D: '#1b62b0', C: '#1c7040' }[s] } }, icon(s))))],
    ['size', 'Taille des cartes', { normale: 'Normale', grande: 'Grande' }],
  ];
  const cur = document.documentElement.dataset;
  dialog((d) => [h('div.dlg', null, h('h2', null, 'Apparence'), opts.map(([k, title, vals, show]) => [h('h3', null, title),
    h('div.pick', null, Object.entries(vals).map(([v, label]) => h('label', null,
      h('input', { type: 'radio', name: k, value: v, checked: cur[k] === v, onchange: async () => {
        try { S.me = (await post('/api/settings', { [k]: v })).me; theme(); render(); } catch (e) { toast(e.message); }
      } }), h('span.opt', null, show?.(v), label))))])),
  h('div.dlgfoot', null, h('button.btn', { onclick: () => d.close() }, 'Fermer'))]);
}
function showHistory() {
  const g = S.table.game, us = S.table.me % 2;
  dialog((d) => [h('div.dlg', null, h('h2', null, 'Feuille de score'),
    g.history.length ? h('table', null,
      h('tr', null, h('th', null, 'Contrat'), h('th', null, 'Nous'), h('th', null, 'Eux')),
      g.history.map((x) => h('tr', null, h('td', null, S.table.seats[x.contract.seat].name, ' ', bidLabel(x.contract), ['', ' coinché', ' surcoinché'][x.contract.coinche], x.success ? ', réussi' : ', chuté'), h('td', null, x.score[us]), h('td', null, x.score[1 - us]))),
      h('tr.total', null, h('td', null, `Total, partie en ${fmt(S.table.rules.target)}`), h('td', null, g.scores[us]), h('td', null, g.scores[1 - us])))
      : h('p', null, 'La première donne est en cours.')),
  h('div.dlgfoot', null, h('button.btn.plain', { onclick: () => { d.close(); showRules(); } }, 'Voir les règles'), h('button.btn', { onclick: () => d.close() }, 'Fermer'))]);
}
function confirmLeave() {
  if (S.table.game?.phase === 'over' || !S.table.game) return send({ type: 'leave' });
  dialog((d) => [h('div.dlg', null, h('h2', null, 'Quitter la partie ?'), h('p', null, S.table.bet ? 'Un robot jouera tes cartes et ta mise reste en jeu. Tu pourras reprendre ta place depuis le salon.' : 'Un robot jouera tes cartes. Tu pourras reprendre ta place depuis le salon.')),
    h('div.dlgfoot', null, h('button.btn.plain', { onclick: () => d.close() }, 'Rester'), h('button.btn.red', { onclick: () => { d.close(); send({ type: 'leave' }); } }, 'Quitter'))]);
}

// ---------- Salle d'attente ----------
function waiting() {
  const t = S.table, humans = t.seats.filter(Boolean).length;
  const place = (i) => {
    const s = t.seats[i];
    if (s) return h('div.place', null, s.name, i === t.me ? ' (toi)' : '', s.away ? ', déconnecté' : '');
    return h('button.place', { 'data-key': `p${i}`, onclick: () => send({ type: 'join', code: t.code, seat: i }) }, 'Place libre, m’asseoir ici');
  };
  const one = [0, 1].some((k) => !t.seats[k] && !t.seats[k + 2]);
  return h('div', null, topbar(), h('main.wait', null,
    h('p', null, 'Code de la table'), h('div.code', null, t.code),
    h('div.row', { style: { 'margin-top': '1rem' } },
      h('button.btn', { 'data-key': 'share', onclick: async () => {
        const url = `${location.origin}/?table=${t.code}`;
        try { await navigator.clipboard.writeText(url); toast('Lien copié. Envoie-le à tes amis.'); } catch { prompt('Copie ce lien :', url); }
      } }, 'Copier le lien d’invitation'),
      h('button.link', { onclick: showRules }, `Règles : partie en ${fmt(t.rules.target)} points`)),
    h('div.places', null, h('div.team', null, h('h3', null, 'Équipe 1'), place(0), place(2)), h('div.team', null, h('h3', null, 'Équipe 2'), place(1), place(3))),
    h('p', null, t.stake ? ['Mise par joueur : ', chips(t.stake), one ? '. Elle ne sera pas prélevée s’il n’y a que des robots en face.' : ''] : 'Partie sans mise.'),
    h('div.row', { style: { 'margin-top': '1.2rem' } },
      t.host ? h('button.btn', { 'data-key': 'start', onclick: () => send({ type: 'start' }) }, humans === 4 ? 'Lancer la partie' : `Lancer avec ${4 - humans} robot${humans < 3 ? 's' : ''}`)
        : h('b', null, `${t.seats.find((s) => s?.host)?.name} lancera la partie.`),
      h('button.link', { onclick: confirmLeave }, 'Quitter la table'))));
}

// ---------- Partie ----------
function game() {
  const t = S.table, g = t.game, me = t.me, us = me % 2;
  const pos = (seat) => (seat - me + 4) % 4;
  const bidding = g.phase === 'bidding' || g.phase === 'surcoinche';
  const active = bidding || g.phase === 'play';

  const seat = (i) => {
    const s = t.seats[i], p = pos(i), last = g.bids.findLast((b) => b.seat === i);
    let say = null;
    if (g.beloteCall?.seat === i) say = h('span.bubble.shout', null, g.beloteCall.word);
    else if (bidding && last) say = h(`span.bubble${last.type.endsWith('coinche') ? '.shout' : ''}`, null, last.type === 'bid' ? bidLabel(last) : { pass: 'Passe', coinche: 'Coinche !', surcoinche: 'Surcoinche !' }[last.type]);
    const turn = active && g.turn === i;
    const ms = turn && t.msLeft !== null ? t.msLeft : null;
    const max = Math.max(ms ?? 0, t.rules.turnSeconds * 1000 || 30000);
    return h(`div.seat.p${p}${turn ? '.turn' : ''}`, null,
      p !== 0 && h('div.mini', { 'aria-hidden': 'true' }, Array.from({ length: g.counts[i] }, () => h('span.card.back'))),
      h('div.plate', null, h('span', null, p === 0 ? 'Toi' : s.name), (s.bot || s.away || g.dealer === i) && h('small', null, [s.bot ? 'robot' : s.away ? 'absent' : '', g.dealer === i ? 'donneur' : ''].filter(Boolean).join(', ')),
        ms !== null && h('i', { style: { 'animation-duration': `${max}ms`, 'animation-delay': `${-(max - ms) - (performance.now() - S.tableAt)}ms` } })),
      say);
  };
  const fresh = g.trick.length === S.prevTrick + 1; S.prevTrick = g.trick.length;
  const trick = h('div.trick', null, g.trick.map((c, i) => card(c.card, { cls: `p${pos(c.seat)} ${fresh && i === g.trick.length - 1 ? 'new' : ''} ${g.trickWinner === c.seat ? 'win' : ''}` })));

  const myTurn = g.phase === 'play' && g.turn === me;
  const hand = h('div.hand', { role: 'group', 'aria-label': 'Ta main' }, g.hand.map((c) => {
    const ok = myTurn && g.legal.includes(c);
    return h('div.slot', null, card(c, { tag: 'button', type: 'button', cls: ok ? 'ok' : myTurn ? 'no' : '', 'data-key': c, 'aria-disabled': String(!ok), onclick: () => { if (ok) send({ type: 'play', card: c }); } }));
  }));

  const k = g.contract;
  const info = h('div.deal-info', null, k ? [h('b', null, bidLabel(k), ['', ' coinché', ' surcoinché'][k.coinche]), h('br'), `par ${k.seat === me ? 'toi' : t.seats[k.seat].name}`] : 'Enchères');
  return h('div.game', null,
    h('header.bar', null,
      h('button.slate', { onclick: showHistory, 'aria-label': `Nous ${g.scores[us]}, eux ${g.scores[1 - us]}. Ouvrir la feuille de score`, 'data-key': 'slate' },
        h('div', null, h('span', null, 'Nous'), h('b.num', null, g.scores[us])), h('div', null, h('span', null, 'Eux'), h('b.num', null, g.scores[1 - us]))),
      info,
      h('div.right', null, t.bet && h('span', { title: 'Mise par joueur' }, chips(t.stake)), !bidding && g.phase !== 'over' && h('span.tricks', null, `Plis ${g.tricks[us]} à ${g.tricks[1 - us]}`), h('button.link', { onclick: confirmLeave }, 'Quitter'))),
    h('main.mat', null, [0, 1, 2, 3].map(seat), trick, centre(t, g, us, me),
      bidding && g.options.canCoinche && g.turn !== me && h('button.btn.red.coinche', { 'data-key': 'fly', onclick: () => send({ type: 'bid', action: { type: 'coinche' } }) }, 'Coincher')),
    hand);
}

function centre(t, g, us, me) {
  const wrap = (...x) => h('div.center', null, h('div.panel', null, ...x));
  const o = g.options;
  if (g.phase === 'surcoinche' && o.canSurcoinche) {
    return wrap(h('h2', null, 'Votre contrat est coinché'), h('div.row', null,
      h('button.btn.plain', { 'data-key': 'pass', onclick: () => send({ type: 'bid', action: { type: 'pass' } }) }, 'Passer'),
      h('button.btn.red', { onclick: () => send({ type: 'bid', action: { type: 'surcoinche' } }) }, 'Surcoincher')));
  }
  if (g.phase === 'bidding' && g.turn === me) {
    const b = S.bid ??= { value: null, trump: null, capot: false };
    if (o.minValue === null) b.capot = o.capot; else if (b.value === null || b.value < o.minValue) b.value = o.minValue;
    if (!o.trumps.includes(b.trump)) b.trump = null;
    const set = (x) => { Object.assign(b, x); render(); };
    const step = (n, label) => h('button', { type: 'button', 'data-key': `st${n}`, 'aria-label': label, disabled: b.capot || o.minValue === null || b.value + n < o.minValue || b.value + n > 180, onclick: () => set({ value: b.value + n }) }, n > 0 ? '+' : '−');
    const said = g.bids.slice(-3).flatMap((x, i) => [i ? ', ' : '', `${x.seat === me ? 'toi' : t.seats[x.seat].name} `, x.type === 'bid' ? h('b', null, bidLabel(x)) : 'passe']);
    return wrap(h('h2', null, 'À toi d’annoncer'), said.length > 0 && h('p.said', null, said),
      o.canBid && [
        h('div.stepper', null, step(-10, 'Baisser de 10'), h('output', null, b.capot ? 'Capot' : b.value), step(10, 'Monter de 10'),
          h('button', { type: 'button', 'data-key': 'capot', style: { padding: '0 .9rem' }, 'aria-pressed': String(b.capot), disabled: o.minValue === null, onclick: () => set({ capot: !b.capot }) }, 'Capot')),
        h('div.trumps', null, o.trumps.map((x) => h(`button${x.length > 1 ? '.word' : ''}`, { type: 'button', 'data-key': `t${x}`, 'aria-pressed': String(b.trump === x), 'aria-label': SUIT[x] ?? null, onclick: () => set({ trump: x }) }, x === 'TA' ? 'Tout atout' : x === 'SA' ? 'Sans atout' : suit(x))))],
      h('div.row', null,
        h('button.btn.plain', { 'data-key': 'pass', onclick: () => send({ type: 'bid', action: { type: 'pass' } }) }, 'Passer'),
        o.canCoinche && h('button.btn.red', { onclick: () => send({ type: 'bid', action: { type: 'coinche' } }) }, 'Coincher'),
        o.canBid && h('button.btn', { 'data-key': 'bid', disabled: !b.trump, onclick: () => { send({ type: 'bid', action: { type: 'bid', value: b.value, capot: b.capot, trump: b.trump } }); S.bid = null; } }, 'Annoncer')));
  }
  if (g.phase !== 'bidding') S.bid = null;
  if (g.phase === 'dealEnd' || g.phase === 'over') {
    const r = g.result, k = r.contract, over = g.phase === 'over', won = g.winner === us;
    const line = (label, a, cls = '') => h(`tr${cls}`, null, h('td', null, label), h('td', null, a[us]), h('td', null, a[1 - us]));
    const mine = t.seats[me];
    return wrap(
      h('h2', null, over ? (won ? 'Vous gagnez la partie !' : 'Partie perdue') : k.team === us ? (r.success ? 'Contrat réussi' : 'Vous chutez') : (r.success ? 'Ils réussissent leur contrat' : 'Ils chutent')),
      h('table', null, h('tr', null, h('th', null, bidLabel(k), ['', ' coinché', ' surcoinché'][k.coinche]), h('th', null, 'Nous'), h('th', null, 'Eux')),
        line('Points des cartes', r.points), (r.belote[0] + r.belote[1]) > 0 && line('Belote', r.belote), line('Marqué', r.score), line('Total', g.scores, '.total')),
      over ? [
        t.payout?.stake > 0 && h('p', { style: { 'margin-bottom': '1rem' } }, t.payout.failed ? 'Le paiement a échoué. Les mises seront rendues au redémarrage du serveur.' : won ? ['Tu remportes ', chips(mine.gain), ` pour ${fmt(t.stake)} misés.`] : ['Tu perds ta mise de ', chips(t.stake), '.']),
        h('div.row', null, h('button.btn.plain', { onclick: () => send({ type: 'leave' }) }, 'Quitter la table'), h('button.btn', { 'data-key': 'again', onclick: () => send({ type: 'again' }) }, 'Rejouer'))]
        : h('div.row', null, h('button.btn', { 'data-key': 'next', disabled: mine.ready, onclick: () => send({ type: 'next' }) }, mine.ready ? 'On attend les autres' : 'Donne suivante')));
  }
  return null;
}

// ---------- Affichage ----------
function render() {
  if (S.spinning) return; // ne pas couper la roue
  const a = document.activeElement, key = $app.contains(a) ? a.dataset.key : null, typed = key === 'code' ? a.value : null;
  $app.replaceChildren(!S.me ? welcome() : !S.table ? lobby() : S.table.game ? game() : waiting());
  if (S.lost) toast('Connexion perdue. Reconnexion en cours...');
  if (key) { const el = $app.querySelector(`[data-key="${CSS.escape(key)}"]`); if (typed) el.value = typed; el?.focus({ preventScroll: true }); }
}

try {
  S.conf = await (await fetch('/api/config')).json();
  document.title = S.conf.nom;
  S.me = (await (await fetch('/api/me')).json()).me;
  theme(); if (S.me) connect(); render();
} catch { $app.append(h('p', { style: { padding: '2rem' } }, 'Le serveur ne répond pas. Recharge la page dans un instant.')); }
