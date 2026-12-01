// Écran TV / vidéoprojecteur : vue publique, lecture seule. Ne reçoit JAMAIS le terme à deviner ni aucun jeton.
import { h, icon, mmss, bindLive, toggleFullscreen, isFullscreen, canFullscreen } from '../dom.js';
import { connectLive, getMeta, clock, syncClock, api, appUrl } from '../api.js';
import { remainingMs } from '../components.js';
import { qrSvg } from '../qr.js';

const LAST_KEY = 'tu.tv.last';
const readLast = () => { try { return localStorage.getItem(LAST_KEY) || ''; } catch { return ''; } };
const saveLast = (c) => { try { localStorage.setItem(LAST_KEY, c); } catch { /* ignoré */ } };

const plural = (n, one, many = one + 's') => `${n} ${n > 1 ? many : one}`;

export async function mount(root, { code }, ctx) {
  document.body.classList.add('tv-body');
  document.title = 'Écran TV – Time\'s Up Urbanisme & Territoires';
  const meta = await getMeta();
  if (!code) { const last = readLast(); if (last) { ctx.navigate(`/tv/${last}`, true); return { destroy() {} }; } return entry(); }

  syncClock();
  let view = null, status = 'ok', lastSig = '', notFound = false, idleTimer = null, poll = null;
  const stage = h('div', { class: 'tv' });
  const vp = h('div', { class: 'tv-viewport' }, stage);
  root.append(vp);

  const fsBtn = canFullscreen() ? h('button', { class: 'tv-fs', onClick: toggleFullscreen, 'aria-label': 'Plein écran' }, icon('desktop'), h('span', null, 'Plein écran (F)')) : null;
  if (fsBtn) vp.append(fsBtn);
  const syncFs = () => { if (fsBtn) fsBtn.lastChild.textContent = isFullscreen() ? 'Quitter le plein écran (F)' : 'Plein écran (F)'; };
  const wakeIdle = () => { vp.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => vp.classList.add('idle'), 3500); };
  const onKey = (e) => { if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) toggleFullscreen(); };
  document.addEventListener('keydown', onKey); document.addEventListener('fullscreenchange', syncFs); vp.addEventListener('mousemove', wakeIdle); wakeIdle();

  const live = connectLive({
    code, tv: true,
    onView: (v) => { saveLast(code); notFound = false; apply(v); },
    onStatus: (s) => { if (s !== status) { status = s; paint(true); } },
    onRevoked: () => { notFound = true; paint(true); },
  });
  // Filet de sécurité : si le flux est coupé, la TV relit l'état toutes les 4 s jusqu'au retour de la connexion.
  poll = setInterval(() => { if (status === 'lost') live.refresh(); }, 4000);

  function apply(v) {
    if (view && v.serverNow < view.serverNow) return;
    view = v;
    if (v.serverNow && !clock.synced) clock.offset = v.serverNow - Date.now();
    paint();
  }

  // Clé d'animation : le décor ne « rentre » en fondu que lorsque l'étape change, pas à chaque mise à jour.
  const stageKey = (v) => [v.phase === 'paused' ? 'turn_running' : v.phase, v.round, v.active.team, v.active.turnNo].join('|');
  const sigOf = (v) => JSON.stringify([status, notFound, v.phase, v.round, v.active, v.scores, v.teams, v.pile, v.lastTurn, v.result, v.debrief, v.rounds]);
  let lastKey = '';

  function paint(force = false) {
    if (notFound) { renderNotFound(); return; }
    if (!view) { stage.replaceChildren(topBar(null), h('div', { class: 'tv-stage' }, h('div', { class: 'tv-lead', style: { alignSelf: 'center' } }, 'Connexion à la partie…'))); return; }
    const sig = sigOf(view);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    const key = stageKey(view);
    const body = screenFor(view);
    if (key === lastKey) body.style.animation = 'none';
    lastKey = key;
    stage.replaceChildren(topBar(view), body);
  }

  function renderNotFound() {
    stage.replaceChildren(topBar(null), h('div', { class: 'tv-stage', style: { alignContent: 'center', justifyItems: 'center', gap: '1.5em', textAlign: 'center' } },
      h('div', { class: 'tv-title' }, 'Partie introuvable'), h('div', { class: 'tv-lead' }, `Le code ${code} ne correspond à aucune partie en cours.`),
      h('a', { class: 'btn primary lg', href: '#/tv', 'data-nav': true, style: { fontSize: '1.3em' }, onClick: () => { try { localStorage.removeItem(LAST_KEY); } catch { /* ignoré */ } } }, 'Saisir un autre code')));
  }

  // ---------- éléments communs ----------
  function topBar(v) {
    const lost = status === 'lost';
    return h('header', { class: 'tv-top' },
      h('div', { class: 'tv-brand' }, h('div', { class: 'mark' }, icon('city')), h('div', null, h('b', null, 'Time\'s Up'), h('span', null, 'Urbanisme & Territoires'))),
      v && v.round ? h('div', { class: 'tv-round' }, h('span', null, `Manche ${v.round} sur 3`), h('div', { class: 'steps' }, [1, 2, 3].map((i) => h('i', { class: i < v.round ? 'done' : i === v.round ? 'on' : '' }))), h('span', null, meta.rounds[v.round - 1].title)) : h('div'),
      h('div', { class: `tv-conn ${lost ? 'lost' : ''}`, role: 'status' }, h('span', { class: `dot ${lost ? 'off' : 'on'}` }), lost ? 'Reconnexion…' : `Partie ${code}`));
  }
  const badge = (t, extra = '') => h('span', { class: `tv-badge t${t} ${extra}` }, t);
  const stage_ = (cls, ...kids) => h('main', { class: `tv-stage ${cls}` }, ...kids);

  function screenFor(v) {
    switch (v.phase) {
      case 'lobby': return lobby(v);
      case 'round_intro': return intro(v);
      case 'turn_ready': return between(v, 'ready');
      case 'turn_running': case 'paused': return turn(v);
      case 'round_end': return between(v, 'end');
      case 'finished': return v.debrief?.visible && v.debrief.card ? debrief(v) : final(v);
      default: return stage_('', h('div', { class: 'tv-lead' }, 'En attente de l\'organisateur…'));
    }
  }

  // ---------- salle d'attente : code + lien + QR (le QR n'est qu'un complément) ----------
  function lobby(v) {
    const url = appUrl(`/j/${code}`);
    let qr = null; try { qr = qrSvg(url, { label: `QR code pour rejoindre la partie ${code}` }); } catch { /* lien et code suffisent */ }
    return stage_('tv-lobby',
      h('div', { class: 'join' },
        h('div', { class: 'tv-eyebrow' }, 'Journée Premier Emploi'),
        h('h1', { class: 'tv-title' }, 'Rejoignez la partie'),
        h('div', { class: 'tv-lead' }, 'Sur votre téléphone, ouvrez ce lien puis saisissez le code :'),
        h('div', { class: 'tv-url' }, `${location.host}/rejoindre`),
        h('div', { class: 'tv-code', 'aria-label': `Code ${code.split('').join(' ')}` }, code)),
      h('div', { class: 'side' },
        qr ? h('div', { class: 'tv-qr' }, qr) : null,
        v.teams.map((t) => h('div', { class: 'tv-teamstat' }, badge(t.team), h('span', null, `Équipe ${t.team}`), h('small', null, !t.joined ? 'en attente…' : t.connected ? 'connectée' : 'reconnexion…')))));
  }

  // ---------- règles de la manche ----------
  function intro(v) {
    const r = meta.rounds[v.round - 1];
    return stage_('tv-intro',
      h('div', { class: 'head' }, icon(r.icon, 'big-ic'), h('div', { style: { display: 'grid', gap: '.4em' } }, h('div', { class: 'tv-eyebrow' }, `Manche ${v.round} sur 3`), h('h1', { class: 'tv-title' }, r.title), h('div', { class: 'tv-lead' }, r.tagline))),
      h('div', { class: 'tv-rules' },
        h('div', { class: 'tv-panel sage' }, h('h3', null, 'Ce qui est permis'), r.allowed.map((t) => h('div', { class: 'tv-rule' }, icon('check'), h('span', null, t)))),
        h('div', { class: 'tv-panel pink' }, h('h3', null, 'Interdit'), r.forbidden.map((t) => h('div', { class: 'tv-rule' }, icon('cross'), h('span', null, t))))));
  }

  // ---------- tour en cours : jamais de carte ----------
  function scorePanels(v) {
    return [1, 2].map((t) => h('div', { class: `tv-score ${v.active.team === t && ['turn_running', 'paused', 'turn_ready'].includes(v.phase) ? 'on' : ''}` },
      badge(t, 'badge-big'), h('div', { class: 'name' }, `Équipe ${t}`), h('div', { class: 'pts' }, v.scores[t].total)));
  }
  function turn(v) {
    const paused = v.phase === 'paused';
    const clockEl = h('div', { class: 'tv-clock', role: 'timer', 'aria-live': 'off' });
    bindLive(clockEl, () => { const ms = remainingMs(v); clockEl.textContent = mmss(ms); clockEl.classList.toggle('low', ms <= 10000 && v.phase === 'turn_running'); });
    const fill = h('i'); const bar = h('div', { class: 'tv-bar' }, fill);
    bindLive(bar, () => { const ms = remainingMs(v); fill.style.transform = `scaleX(${Math.max(0, Math.min(1, ms / (v.active.turnSeconds * 1000)))})`; bar.classList.toggle('low', ms <= 10000 && v.phase === 'turn_running'); });
    const toursDone = Math.max(0, v.active.turnNo - 1);
    return stage_('tv-turn',
      h('div', { class: 'main' },
        h('div', { class: 'who' }, badge(v.active.team), `Équipe ${v.active.team} joue`),
        clockEl, bar,
        paused ? h('div', { class: 'tv-pause' }, icon('pause'), h('b', null, 'Pause')) : null),
      h('div', { class: 'tv-side' }, scorePanels(v),
        h('div', { class: 'tv-panel tv-mini' },
          h('div', { class: 'row2' }, h('span', null, `Tour ${Math.min(v.active.turnNo, v.active.turnsTotal)} sur ${v.active.turnsTotal}`), h('span', null, `${v.pile.foundInRound}/${v.pile.total} cartes trouvées`)),
          h('div', { class: 'tv-bar' }, h('i', { style: { transform: `scaleX(${Math.min(1, toursDone / Math.max(1, v.active.turnsTotal))})` } })))));
  }

  // ---------- entre deux tours / fin de manche ----------
  function between(v, kind) {
    const lt = v.lastTurn;
    if (kind === 'ready') {
      return stage_('tv-between',
        h('div', { class: 'l' }, h('div', { class: 'tv-eyebrow' }, `Tour ${v.active.turnNo} sur ${v.active.turnsTotal}`), h('h1', { class: 'tv-title' }, `Équipe ${v.active.team}, préparez-vous !`),
          h('div', { class: 'tv-lead' }, `Le chronomètre de ${v.active.turnSeconds} secondes démarre à l'initiative de l'équipe.`),
          lt ? h('div', { class: 'tv-panel blue' }, h('h3', null, `Dernier tour – équipe ${lt.team} : ${plural(lt.found.length, 'carte trouvée')}`),
            lt.found.length ? h('div', { class: 'tv-chips' }, lt.found.map((f) => h('span', { class: 'tv-chip' }, f.term))) : h('div', { class: 'tv-recap-note' }, 'Aucune carte trouvée.')) : null),
        h('div', { class: 'r' }, scorePanels(v)));
    }
    const r = v.rounds?.[v.round - 1];
    const last = v.round >= 3;
    return stage_('tv-between',
      h('div', { class: 'l' }, h('div', { class: 'tv-eyebrow' }, `Manche ${v.round} terminée`), h('h1', { class: 'tv-title' }, meta.rounds[v.round - 1].title),
        r ? h('div', { class: 'tv-lead' }, `${plural(r.total, 'carte trouvée')} sur ${meta.cardCount}.`) : null,
        h('div', { class: 'tv-panel sage' }, h('div', { class: 'tv-lead', style: { color: 'var(--navy)' } }, last ? 'Place aux résultats finaux…' : 'Les 40 cartes sont remélangées pour la manche suivante.'))),
      h('div', { class: 'r' }, scorePanels(v)));
  }

  // ---------- résultats ----------
  function final(v) {
    const r = v.result;
    const title = r.draw ? 'Égalité parfaite !' : `Victoire de l'équipe ${r.winner}`;
    const sub = r.draw ? `Les deux équipes terminent avec ${plural(r.totals[1], 'point')}.` : `${plural(r.totals[r.winner], 'point')} contre ${r.totals[r.winner === 1 ? 2 : 1]}.`;
    return stage_('tv-final',
      h('div', { class: 'l' }, icon('trophy', 'trophy'), h('div', { class: 'tv-eyebrow' }, 'Résultats finaux'), h('h1', { class: 'tv-title' }, title), h('div', { class: 'tv-lead' }, sub)),
      h('div', { style: { display: 'grid', gap: '1.4em' } },
        h('div', { class: 'tv-bigs' }, [1, 2].map((t) => h('div', { class: `tv-big ${!r.draw && r.winner === t ? 'win' : ''}` }, h('div', { class: 'lbl' }, `Équipe ${t}`), h('div', { class: 'n' }, r.totals[t])))),
        h('div', { class: 'tv-panel' }, h('table', { class: 'tv-table' },
          h('thead', null, h('tr', null, h('th', null, 'Manche'), h('th', null, 'Équipe 1'), h('th', null, 'Équipe 2'), h('th', null, 'Cartes'))),
          h('tbody', null, (v.rounds || []).map((x) => h('tr', null, h('td', null, `${x.round}. ${x.title}`), h('td', null, x.found[1]), h('td', null, x.found[2]), h('td', null, `${x.total}/${meta.cardCount}`))))))));
  }

  // ---------- débrief collectif : affiché seulement quand l'organisateur le décide (partie terminée) ----------
  function debrief(v) {
    const d = v.debrief, c = d.card;
    return stage_('tv-debrief',
      h('div', { class: 'head' }, icon(c.familyIcon), h('div', { style: { display: 'grid', gap: '.3em' } }, h('div', { class: 'tv-eyebrow' }, `${c.family} · ${c.difficultyLabel}`), h('div', { class: 'term' }, c.term)),
        h('div', { class: 'count' }, `${d.index + 1} / ${d.total}`)),
      h('div', { class: 'blocks' },
        h('div', { class: 'tv-panel blue blk' }, h('h3', null, 'Définition'), h('p', null, c.definition)),
        h('div', { class: 'tv-panel blk' }, h('h3', null, 'Exemple concret'), h('p', null, c.example)),
        h('div', { class: 'tv-panel sage blk job' }, h('h3', null, 'Métier associé'), h('p', null, c.job))));
  }

  // ---------- saisie du code (adresse /tv sans code) ----------
  function entry() {
    let err = '';
    const input = h('input', { class: 'input code-input', maxLength: 5, placeholder: 'XXXXX', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Code de la partie' });
    const box = h('div', { class: 'box' });
    const draw = () => box.replaceChildren(h('div', { class: 'brand', style: { justifyContent: 'center' } }, h('div', { class: 'brand-mark' }, icon('city')), h('div', { class: 'brand-name' }, 'Time\'s Up', h('span', null, 'Écran TV / vidéoprojecteur'))),
      h('h1', null, 'Afficher la partie'), h('p', { class: 'muted' }, 'Saisissez le code de partie affiché sur l\'ordinateur de l\'organisateur. Cet écran est en lecture seule.'), input,
      err ? h('div', { class: 'error-box', role: 'alert' }, err) : null, h('button', { class: 'btn primary lg block', onClick: go }, 'Afficher'));
    async function go() {
      const c = input.value.trim().toUpperCase();
      try { await api(`/api/games/${c}/exists`); ctx.navigate(`/tv/${c}`); } catch (e) { err = e.code === 'not_found' ? 'Aucune partie avec ce code.' : e.message; draw(); }
    }
    input.addEventListener('input', () => { input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    draw();
    const el = h('div', { class: 'tv-entry' }, box); root.append(el);
    return { destroy() { document.body.classList.remove('tv-body'); el.remove(); } };
  }

  return {
    destroy() {
      document.body.classList.remove('tv-body'); live.close(); clearInterval(poll); clearTimeout(idleTimer);
      document.removeEventListener('keydown', onKey); document.removeEventListener('fullscreenchange', syncFs); vp.remove();
    },
  };
}
