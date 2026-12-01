// Composants partagés entre l'interface équipe et l'interface organisateur.
import { h, icon, mmss, bindLive } from './dom.js';
import { clock } from './api.js';

export const brand = (sub = 'Urbanisme & Territoires') =>
  h('div', { class: 'brand' },
    h('div', { class: 'brand-mark' }, icon('city')),
    h('div', { class: 'brand-name' }, 'Time\'s Up', h('span', null, sub)));

export const teamName = (t) => h('span', { class: 'team-name' }, h('i', { class: `t${t}` }), `Équipe ${t}`);
export const teamChip = (t) => h('span', { class: `chip t${t}` }, `Équipe ${t}`);

export function remainingMs(view) {
  const a = view.active;
  if (view.phase === 'turn_running' && a.endsAt) return Math.max(0, a.endsAt - clock.now());
  return a.remainingMs ?? 0;
}

/** Texte chronomètre + barre, mis à jour toutes les 100 ms depuis l'heure serveur. */
export function timerText(view, cls = 'time') {
  const el = h('span', { class: cls });
  return bindLive(el, () => {
    const ms = remainingMs(view);
    el.textContent = mmss(ms);
    el.classList.toggle('low', ms <= 10000 && view.phase === 'turn_running');
  });
}
export function timerBar(view, cls = '') {
  const fill = h('i');
  const bar = h('div', { class: `bar ${cls}` }, fill);
  return bindLive(bar, () => {
    const ms = remainingMs(view);
    const total = view.active.turnSeconds * 1000;
    fill.style.transform = `scaleX(${Math.max(0, Math.min(1, ms / total))})`;
    bar.classList.toggle('low', ms <= 10000 && view.phase === 'turn_running');
  });
}
export function timerRing(view) {
  const R = 84, C = 2 * Math.PI * R;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 190 190');
  const mk = (c) => { const e = document.createElementNS(ns, 'circle'); e.setAttribute('cx', 95); e.setAttribute('cy', 95); e.setAttribute('r', R); e.setAttribute('class', c); return e; };
  const bg = mk('bg'), fg = mk('fg');
  fg.setAttribute('stroke-dasharray', C);
  svg.append(bg, fg);
  const num = h('div', { class: 'num' });
  const wrap = h('div', { class: 'ringwrap', role: 'timer' }, svg, num);
  return bindLive(wrap, () => {
    const ms = remainingMs(view);
    num.textContent = mmss(ms);
    fg.setAttribute('stroke-dashoffset', C * (1 - Math.max(0, Math.min(1, ms / (view.active.turnSeconds * 1000)))));
    fg.classList.toggle('low', ms <= 10000 && view.phase === 'turn_running');
  });
}

// ---------- 10. Tableau des scores ----------
export function scoreboard(view, { me = null, showRounds = true } = {}) {
  const s = view.scores;
  const lead = s[1].total === s[2].total ? 0 : s[1].total > s[2].total ? 1 : 2;
  const row = (t) => h('tr', { class: me === t ? 'me' : '' },
    h('td', null, teamName(t)),
    showRounds ? [0, 1, 2].map((i) => h('td', null, view.round > i || view.phase === 'finished' || s[t].rounds[i] ? s[t].rounds[i] : '–')) : null,
    h('td', { class: `total ${lead === t ? 'leader' : ''}` }, s[t].total));
  return h('table', { class: 'score-table', 'aria-label': 'Tableau des scores' },
    h('thead', null, h('tr', null, h('th', null, 'Équipe'), showRounds ? ['M1', 'M2', 'M3'].map((m) => h('th', null, m)) : null, h('th', null, 'Total'))),
    h('tbody', null, row(1), row(2)));
}

// ---------- règles d'une manche (écran de transition) ----------
export function roundRules(meta, n, { compact = false } = {}) {
  const r = meta.rounds[n - 1];
  return h('div', { class: 'stack' },
    h('div', { class: 'hero' },
      h('div', { class: 'round-steps' }, [1, 2, 3].map((i) => h('i', { class: i < n ? 'done' : i === n ? 'on' : '' }))),
      h('div', { style: { height: '14px' } }),
      h('div', { class: 'eyebrow' }, `Manche ${n} sur 3`),
      h('h1', null, r.title),
      compact ? null : h('div', { style: { marginTop: '6px' } }, icon(r.icon, 'big-ic')),
      h('p', { class: 'muted', style: { marginTop: '8px' } }, r.tagline)),
    h('div', { class: 'rules' },
      r.allowed.map((t) => h('div', { class: 'rule yes' }, icon('check'), h('span', null, t))),
      r.forbidden.map((t) => h('div', { class: 'rule no' }, icon('cross'), h('span', null, 'Interdit : ' + t.charAt(0).toLowerCase() + t.slice(1))))),
    compact ? null : h('div', { class: 'card soft small' }, h('b', null, 'Pour toutes les manches'),
      h('ul', { style: { paddingLeft: '18px', marginTop: '6px' } }, meta.commonRules.map((t) => h('li', null, t)))));
}

// ---------- 12. Résultats finaux ----------
export function finalResults(view, meta) {
  const r = view.result;
  const title = r.draw ? 'Résultat nul' : `Victoire de l'équipe ${r.winner}`;
  const sub = r.draw ? `Les deux équipes terminent à égalité avec ${r.totals[1]} point${r.totals[1] > 1 ? 's' : ''}.` : `${r.totals[r.winner]} points contre ${r.totals[r.winner === 1 ? 2 : 1]}.`;
  const rounds = view.rounds || [];
  return h('div', { class: 'stack' },
    h('div', { class: 'hero' }, icon('trophy', 'trophy'), h('div', { style: { height: '8px' } }),
      h('div', { class: 'eyebrow' }, 'Résultats finaux'), h('h1', null, title), h('p', { class: 'muted', style: { marginTop: '6px' } }, sub)),
    h('div', { class: 'bigscores' }, [1, 2].map((t) => h('div', { class: `bigscore ${!r.draw && r.winner === t ? 'win' : ''}` }, h('div', { class: 'lbl' }, `Équipe ${t}`), h('div', { class: 'n' }, r.totals[t])))),
    scoreboard(view),
    h('div', { class: 'card soft stack-sm' }, h('h3', null, 'Statistiques des manches'),
      h('table', { class: 'score-table' },
        h('thead', null, h('tr', null, h('th', null, 'Manche'), h('th', null, 'É1'), h('th', null, 'É2'), h('th', null, 'Cartes'), h('th', null, 'Passées'))),
        h('tbody', null, rounds.map((x) => h('tr', null, h('td', null, `${x.round}. ${x.title}`), h('td', null, x.found[1]), h('td', null, x.found[2]),
          h('td', { class: 'total' }, `${x.total}/${meta.cardCount}`), h('td', null, x.passes))))),
      h('p', { class: 'small muted' }, `${r.cardsFound} cartes trouvées au total sur ${r.turns} tours · ${r.distinctFound} termes différents découverts sur ${meta.cardCount}.`)));
}

// ---------- 13. Débrief pédagogique ----------
export function debriefCards(view, { scrollToFocus = false } = {}) {
  const d = view.debrief;
  if (!d || !d.cards.length) return h('div', { class: 'card soft center' }, h('p', { class: 'muted' }, 'Aucun terme sélectionné pour le débrief.'));
  const list = h('div', { class: 'deb-list' }, d.cards.map((c, i) =>
    h('article', { class: `deb-card ${i === d.focus ? 'focus' : ''}`, 'data-i': i },
      h('div', { class: 'deb-head' }, h('div', { class: 'deb-ic' }, icon(c.familyIcon)),
        h('div', { class: 'grow' }, h('h3', null, c.term), h('div', { class: 'row wrap', style: { gap: '6px', marginTop: '6px' } }, h('span', { class: 'chip sage' }, c.family), h('span', { class: 'chip' }, c.difficultyLabel)))),
      h('div', { class: 'deb-sec' }, h('span', null, 'Définition'), h('div', null, c.definition)),
      h('div', { class: 'deb-sec' }, h('span', null, 'Exemple concret'), h('div', null, c.example)),
      h('div', { class: 'deb-sec job' }, h('span', null, 'Métier associé'), h('div', null, c.job)))));
  if (scrollToFocus) requestAnimationFrame(() => list.querySelector('.focus')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  return list;
}

export function difficultyPills(current) {
  const items = [['facile', 'Facile'], ['intermediaire', 'Intermédiaire'], ['expert', 'Expert']];
  return h('div', { class: 'pills', 'aria-label': 'Niveau de difficulté' }, items.map(([id, l]) => h('span', { class: `pill ${current === id ? 'on' : ''}` }, l)));
}

export function connBanner(status) {
  return status === 'lost' ? h('div', { class: 'conn', role: 'alert' }, 'Connexion perdue – reconnexion en cours…') : null;
}
