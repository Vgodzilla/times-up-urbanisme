// Interface équipe (smartphone) : salle d'attente, jeu, attente, transitions, résultats, débrief.
import { h, icon, toast, mmss, clear } from '../dom.js';
import { api, connectLive, sessions, getMeta, clock, syncClock } from '../api.js';
import { brand, teamChip, scoreboard, roundRules, finalResults, debriefCards, difficultyPills, timerText, timerBar, timerRing, remainingMs, connBanner, teamName } from '../components.js';

const sizeClass = (t) => (t.length <= 9 ? '' : t.length <= 14 ? 'l2' : t.length <= 22 ? 'l3' : 'l4');
const vibrate = (p) => { try { navigator.vibrate?.(p); } catch { /* non supporté */ } };

export async function mount(root, { code }, ctx) {
  const sess = sessions.team(code);
  if (!sess) { ctx.navigate(`/j/${code}`, true); return { destroy() {} }; }
  const meta = await getMeta();
  syncClock();
  let view = null, status = 'ok', pending = false, lastSig = '', tab = 'results', lastFocus = -1, wake = null, expiryTimer = null;
  const host = h('div');
  root.append(host);

  const live = connectLive({
    code, token: sess.token,
    onView: (v) => apply(v),
    onStatus: (s) => { if (s !== status) { status = s; paint(true); } },
    onRevoked: () => { sessions.clearTeam(code); toast('Votre place a été libérée par l\'organisateur.', 'err'); ctx.navigate(`/j/${code}`, true); },
  });

  function apply(v) {
    if (view && v.serverNow < view.serverNow) return;
    view = v;
    if (v.serverNow) { const drift = v.serverNow - Date.now(); if (!clock.synced) clock.offset = drift; }
    paint();
  }

  const sigOf = (v) => JSON.stringify([status, tab, v.phase, v.round, v.active.team, v.active.turnId, v.active.turnNo, v.active.endsAt, v.active.remainingMs,
    v.card?.seq, v.card?.term, v.scores, v.pile.remaining, v.phase === 'lobby' ? v.teams : v.teams.map((t) => t.joined), v.lastTurn?.turnId, v.result, v.debrief, pending]);

  function paint(force = false) {
    if (!view) return;
    const s = sigOf(view);
    if (!force && s === lastSig) return;
    lastSig = s;
    clear(host).append(...[connBanner(status), screenFor(view)].filter(Boolean));
    manageWake();
    scheduleExpiryCheck();
  }

  // Filet de sécurité : si le flux temps réel est interrompu, on relit l'état au moment où le chronomètre atteint zéro.
  function scheduleExpiryCheck() {
    clearTimeout(expiryTimer);
    if (view?.phase === 'turn_running' && view.active.endsAt) {
      const ms = view.active.endsAt - clock.now();
      expiryTimer = setTimeout(() => live.refresh(), Math.max(0, ms) + 700);
    }
  }

  async function manageWake() {
    const need = view?.phase === 'turn_running' && view.me.team === view.active.team;
    try {
      if (need && !wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
      else if (!need && wake) { await wake.release(); wake = null; }
    } catch { /* non supporté ou refusé */ }
  }

  async function act(type, extra = {}) {
    if (pending) return;
    pending = true; paint(true);
    try {
      const r = await api(`/api/games/${code}/action`, { method: 'POST', token: sess.token, body: { type, ...extra } });
      if (type === 'found') vibrate(40);
      if (type === 'pass') vibrate(20);
      apply(r.view);
    } catch (e) {
      toast(e.message, 'err');
      if (['stale_card', 'time_over', 'wrong_phase', 'not_your_turn'].includes(e.code)) live.refresh();
    } finally { pending = false; paint(true); }
  }

  // ---------- structure commune ----------
  const me = () => view.me.team;
  const hud = (v) => h('div', { class: 'hud' },
    h('div', { class: 'who' }, teamChip(me()), v.round ? h('span', { class: 'chip' }, `Manche ${v.round}/3`) : null),
    h('div', { class: 'score' }, `${v.scores[me()].total} pt${v.scores[me()].total > 1 ? 's' : ''}`));
  const shell = (...kids) => h('main', { class: 'screen' }, ...kids);

  function screenFor(v) {
    switch (v.phase) {
      case 'lobby': return lobby(v);
      case 'round_intro': return roundIntro(v);
      case 'turn_ready': return v.active.team === me() ? readyActive(v) : readyWait(v);
      case 'turn_running': return v.active.team === me() ? play(v) : waiting(v);
      case 'paused': return v.active.team === me() ? play(v) : waiting(v);
      case 'round_end': return roundEnd(v);
      case 'finished': return finished(v);
      default: return shell(h('p', null, 'Chargement…'));
    }
  }

  // 04. Salle d'attente
  function lobby(v) {
    const other = v.teams.find((t) => t.team !== me());
    return shell(
      h('div', { class: 'topbar' }, brand(), teamChip(me())),
      h('div', { class: 'stack-lg', style: { flex: 1 } },
        h('div', { class: 'hero' }, icon('users', 'big-ic'), h('div', { style: { height: '8px' } }),
          h('div', { class: 'eyebrow' }, `Partie ${code}`), h('h1', null, `Équipe ${me()}, vous êtes connectés !`),
          h('p', { class: 'muted', style: { marginTop: '8px' } }, 'Gardez cet écran ouvert. L\'organisateur lancera la partie.')),
        h('div', { class: 'card soft stack-sm' },
          h('div', { class: 'row' }, h('span', { class: 'dot on' }), h('b', null, `Équipe ${me()} (vous)`)),
          h('div', { class: 'row' }, h('span', { class: `dot ${other.joined ? (other.connected ? 'on' : 'off') : 'wait'}` }), h('b', null, `Équipe ${other.team}`),
            h('span', { class: 'muted small' }, other.joined ? (other.connected ? 'connectée' : 'déconnectée') : 'en attente…'))),
        h('details', { class: 'card' }, h('summary', { style: { fontWeight: 700, color: 'var(--navy)', cursor: 'pointer' } }, 'Les 3 manches en bref'),
          h('div', { class: 'stack-sm', style: { marginTop: '12px' } }, meta.rounds.map((r) => h('div', null, h('b', null, `${r.number}. ${r.title}`), h('div', { class: 'small muted' }, r.tagline)))))),
      h('p', { class: 'xs muted center' }, '1 point par carte trouvée · 40 cartes · 3 manches'));
  }

  // 11. Transition : règles de la manche
  function roundIntro(v) {
    return shell(hud(v), h('div', { style: { height: '8px' } }), roundRules(meta, v.round),
      h('div', { class: 'spacer' }), h('div', { class: 'info-box center', style: { marginTop: '16px' } }, 'En attente du lancement de la manche par l\'organisateur…'));
  }

  const lastTurnCard = (v) => {
    const lt = v.lastTurn;
    if (!lt) return null;
    return h('div', { class: 'card soft stack-sm' }, h('div', { class: 'row between' }, h('b', null, 'Dernier tour'), teamChip(lt.team)),
      lt.found.length ? h('div', { class: 'row wrap', style: { gap: '6px' } }, lt.found.map((f) => h('span', { class: 'chip sage' }, f.term)))
        : h('p', { class: 'small muted' }, 'Aucune carte trouvée.'),
      h('p', { class: 'xs muted' }, `${lt.found.length} trouvée${lt.found.length > 1 ? 's' : ''} · ${lt.passed} passée${lt.passed > 1 ? 's' : ''}`));
  };

  // Tour prêt – équipe active
  function readyActive(v) {
    const r = meta.rounds[v.round - 1];
    return shell(hud(v), h('div', { style: { height: '8px' } }),
      h('div', { class: 'hero' }, h('div', { class: 'eyebrow' }, `Tour ${v.active.turnNo} sur ${v.active.turnsTotal}`), h('h1', null, 'À vous de jouer !'),
        h('p', { class: 'muted', style: { marginTop: '8px' } }, `Manche ${v.round} – ${r.title}. Choisissez qui décrit, puis lancez le chronomètre : ${v.active.turnSeconds} secondes.`)),
      h('div', { class: 'rules', style: { marginTop: '14px' } }, r.forbidden.map((t) => h('div', { class: 'rule no' }, icon('cross'), h('span', null, t)))),
      h('div', { style: { height: '14px' } }), lastTurnCard(v), h('div', { class: 'spacer' }),
      h('div', { style: { height: '16px' } }),
      h('button', { class: 'btn ok lg block', disabled: pending, onClick: () => act('start_turn') }, icon('play'), `Démarrer mon tour (${v.active.turnSeconds} s)`));
  }

  // Tour prêt – équipe en attente
  function readyWait(v) {
    return shell(hud(v), h('div', { style: { height: '8px' } }),
      h('div', { class: 'hero' }, icon('clock', 'big-ic'), h('div', { style: { height: '8px' } }), h('div', { class: 'eyebrow' }, `Tour ${v.active.turnNo} sur ${v.active.turnsTotal}`),
        h('h1', null, `L'équipe ${v.active.team} se prépare`), h('p', { class: 'muted', style: { marginTop: '8px' } }, 'Vous jouerez au prochain tour. Ne regardez pas son écran !')),
      h('div', { style: { height: '16px' } }), lastTurnCard(v), h('div', { style: { height: '16px' } }), scoreboard(v, { me: me() }));
  }

  // 06-07. Écran de jeu + carte active
  function play(v) {
    const c = v.card;
    const paused = v.phase === 'paused';
    const ms = remainingMs(v);
    const locked = pending || paused || !c;
    const termEl = c ? h('div', { class: `term ${sizeClass(c.term)}`, 'aria-live': 'polite' }, c.term) : h('div', { class: 'term l3' }, paused ? 'Pause' : '…');
    return h('main', { class: 'screen play' }, hud(v), h('div', { style: { height: '10px' } }), difficultyPills(c?.difficulty), h('div', { style: { height: '10px' } }),
      h('section', { class: 'gamecard', 'aria-label': 'Carte active' },
        h('div', { class: 'cat' }, c ? [icon(c.familyIcon), h('span', null, c.family)] : null),
        termEl,
        h('div', { style: { width: '100%', display: 'grid', gap: '12px', justifyItems: 'center' } }, timerText(v), timerBar(v)),
        paused ? h('div', { class: 'overlay' }, h('div', { class: 'stack' }, icon('pause', 'big-ic'), h('h2', { style: { color: '#fff' } }, 'Partie en pause'), h('p', null, `Temps restant : ${mmss(v.active.remainingMs ?? ms)}`))) : null),
      h('div', { style: { height: '12px' } }),
      h('div', { class: 'actions' },
        h('button', { class: 'btn soft', disabled: locked || v.pile.remaining <= 1, onClick: () => act('pass', { seq: c.seq }) }, icon('next'), 'PASSER'),
        h('button', { class: 'btn ok', disabled: locked, onClick: (e) => { e.currentTarget.classList.add('flash'); act('found', { seq: c.seq }); } }, icon('check'), 'TROUVÉ')),
      h('p', { class: 'xs muted center', style: { marginTop: '10px' } }, `Tour ${v.active.turnNo}/${v.active.turnsTotal} · ${v.pile.remaining} carte${v.pile.remaining > 1 ? 's' : ''} restante${v.pile.remaining > 1 ? 's' : ''} dans la pioche`));
  }

  // 08-09. Équipe inactive : attente + chronomètre
  function waiting(v) {
    const paused = v.phase === 'paused';
    return shell(hud(v), h('div', { style: { height: '8px' } }),
      h('div', { class: 'hero' }, h('div', { class: 'eyebrow' }, `Tour ${v.active.turnNo} sur ${v.active.turnsTotal}`), h('h1', null, `L'équipe ${v.active.team} joue`),
        h('p', { class: 'muted', style: { marginTop: '6px' } }, paused ? 'La partie est en pause.' : 'Observez en silence : la carte reste secrète.')),
      h('div', { style: { height: '10px' } }), timerRing(v), h('div', { style: { height: '14px' } }), scoreboard(v, { me: me() }),
      h('div', { class: 'spacer' }), h('p', { class: 'xs muted center', style: { marginTop: '14px' } }, `Prochain tour : équipe ${me()}`));
  }

  // 11. Fin de manche
  function roundEnd(v) {
    const r = v.rounds?.[v.round - 1];
    const last = v.round >= 3;
    return shell(hud(v), h('div', { style: { height: '8px' } }),
      h('div', { class: 'hero' }, icon('flag', 'big-ic'), h('div', { style: { height: '8px' } }), h('div', { class: 'eyebrow' }, `Manche ${v.round} terminée`), h('h1', null, meta.rounds[v.round - 1].title),
        r ? h('p', { class: 'muted', style: { marginTop: '6px' } }, `${r.total} carte${r.total > 1 ? 's' : ''} trouvée${r.total > 1 ? 's' : ''} sur ${meta.cardCount} · ${r.passes} passée${r.passes > 1 ? 's' : ''}`) : null),
      h('div', { style: { height: '14px' } }), scoreboard(v, { me: me() }), h('div', { style: { height: '14px' } }), lastTurnCard(v), h('div', { class: 'spacer' }),
      h('div', { class: 'info-box center', style: { marginTop: '16px' } }, last ? 'En attente des résultats finaux…' : 'Les 40 cartes sont remélangées. En attente de la manche suivante…'));
  }

  // 12-13. Résultats + débrief
  function finished(v) {
    if (v.debrief && v.debrief.focus !== lastFocus && lastFocus !== -1 && tab !== 'debrief') tab = 'debrief';
    const focusChanged = v.debrief && v.debrief.focus !== lastFocus;
    lastFocus = v.debrief ? v.debrief.focus : -1;
    return shell(h('div', { class: 'topbar' }, brand(), teamChip(me())),
      h('div', { class: 'pills', style: { marginBottom: '18px' } },
        h('button', { class: `pill ${tab === 'results' ? 'on' : ''}`, onClick: () => { tab = 'results'; paint(true); } }, 'Résultats'),
        h('button', { class: `pill ${tab === 'debrief' ? 'on' : ''}`, onClick: () => { tab = 'debrief'; paint(true); } }, 'Débrief')),
      tab === 'results' ? finalResults(v, meta)
        : h('div', { class: 'stack' }, h('div', null, h('div', { class: 'eyebrow' }, 'Débrief pédagogique'), h('h2', null, 'Les termes à retenir'), h('p', { class: 'muted small' }, 'Sélection de l\'organisateur : définition, exemple et métier associé.')), debriefCards(v, { scrollToFocus: focusChanged })));
  }

  return {
    destroy() { live.close(); clearTimeout(expiryTimer); try { wake?.release(); } catch { /* ignore */ } host.remove(); },
  };
}
