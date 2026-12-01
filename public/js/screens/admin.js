// 14. Interface organisateur (ordinateur) : pilotage complet de la partie.
import { h, icon, toast, mmss, clear, copyText, bindLive, toggleFullscreen, canFullscreen } from '../dom.js';
import { qrSvg } from '../qr.js';
import { api, connectLive, sessions, getMeta, clock, syncClock, appUrl } from '../api.js';
import { brand, teamName, teamChip, scoreboard, roundRules, finalResults, remainingMs, timerText, connBanner } from '../components.js';

const TOURS = Symbol('tours');
const EVENT_LABELS = {
  game_created: 'Partie créée', team_joined: (p) => `Équipe ${p.team} connectée`, team_released: (p) => `Place de l'équipe ${p.team} libérée`,
  configured: 'Paramètres modifiés', round_entered: (p) => `Manche ${p.round} préparée (40 cartes mélangées)`, round_launched: (p) => `Manche ${p.round} lancée`,
  turn_started: (p) => `Tour ${p.turnId} – équipe ${p.team} démarre`, found: (p) => `Équipe ${p.team} : carte trouvée`, pass: (p) => `Équipe ${p.team} : carte passée`,
  turn_ended: (p) => `Tour ${p.turnId} terminé (${{ timeout: 'temps écoulé', organizer: 'organisateur', deck_empty: 'pioche épuisée' }[p.reason] || p.reason})`,
  paused: 'Pause', resumed: 'Reprise', game_finished: 'Partie terminée', reset: 'Partie réinitialisée',
  rejected: (p) => `Action refusée (${p.type}, ${p.why === 'not_your_turn' ? 'hors tour' : p.why === 'stale_card' ? 'carte déjà traitée' : p.why})`,
};

function region(parent, cls = '') {
  const el = h('div', { class: cls });
  parent.append(el);
  let last = null;
  return { el, set(sig, build) { if (sig === last) return; last = sig; clear(el); const n = build(); if (n) el.append(n); } };
}

export async function mount(root, { code }, ctx) {
  const meta = await getMeta();
  const host = h('div');
  root.append(host);
  let token = sessions.org(code);

  if (!token) return loginScreen();
  syncClock();

  function loginScreen() {
    let err = '', busy = false;
    const pw = h('input', { class: 'input', type: 'password', placeholder: 'Mot de passe organisateur', autocomplete: 'current-password' });
    const draw = () => clear(host).append(h('main', { class: 'screen' }, h('div', { class: 'topbar' }, brand(), h('button', { class: 'btn ghost sm', onClick: () => ctx.navigate('/') }, 'Accueil')),
      h('div', { class: 'stack-lg', style: { margin: 'auto 0' } },
        h('div', null, h('div', { class: 'eyebrow' }, `Partie ${code}`), h('h1', null, 'Reprendre le pilotage')),
        meta.requiresPassword
          ? h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Cette partie a été créée depuis un autre navigateur. Saisissez le mot de passe organisateur pour en reprendre le contrôle.'), pw,
            err ? h('div', { class: 'error-box' }, err) : null,
            h('button', { class: 'btn primary block', disabled: busy, onClick: go }, 'Reprendre la main'))
          : h('div', { class: 'stack' }, h('div', { class: 'info-box' }, 'Cette partie a été créée depuis un autre navigateur et aucun mot de passe organisateur n\'est configuré sur le serveur : rouvrez-la depuis le navigateur d\'origine, ou créez une nouvelle partie.'),
            h('button', { class: 'btn primary block', onClick: () => ctx.navigate('/creer') }, 'Créer une nouvelle partie')))));
    async function go() {
      busy = true; err = ''; draw();
      try { const r = await api(`/api/games/${code}/organizer-login`, { method: 'POST', body: { password: pw.value } }); sessions.setOrg(code, r.organizerToken); ctx.navigate(`/organisateur/${code}`, true); }
      catch (e) { err = e.message; busy = false; draw(); }
    }
    draw();
    return { destroy: () => host.remove() };
  }

  // ------------------------------------------------------------------ état
  let view = null, status = 'ok', peekOn = false, busy = false;
  let cfgInflight = 0, draftSel = null, selInflight = 0;
  const lastSeenFocus = { v: -1 };

  const live = connectLive({
    code, token,
    onView: (v) => { if (view && v.serverNow < view.serverNow) return; view = v; draw(); },
    onStatus: (s) => { if (s !== status) { status = s; draw(true); } },
    onRevoked: () => { sessions.clearOrg(code); toast('Session organisateur invalide.', 'err'); ctx.navigate('/creer', true); },
  });

  async function act(type, payload = {}, { silent = false } = {}) {
    try {
      const r = await api(`/api/games/${code}/action`, { method: 'POST', token, body: { type, ...payload } });
      if (view && r.view.serverNow >= view.serverNow) view = r.view;
      draw();
      return r;
    } catch (e) { if (!silent) toast(e.message, 'err'); live.refresh(); return null; }
  }
  const guarded = async (fn) => { if (busy) return; busy = true; try { await fn(); } finally { busy = false; draw(true); } };
  const ask = (msg) => window.confirm(msg);

  // ------------------------------------------------------------------ squelette
  const page = h('main', { class: 'screen wide admin' });
  const banner = h('div');
  host.append(banner, page);
  const R = {};
  const head = (R.head = region(page, ''));
  const progress = (R.progress = region(page, ''));
  page.append(h('div', { style: { height: '22px' } }));
  const grid = h('div', { class: 'admin-grid' });
  const left = h('div', { class: 'col' }), right = h('div', { class: 'col' });
  grid.append(left, right);
  page.append(grid);
  R.control = region(left); R.turn = region(left); R.config = region(left); R.rules = region(left); R.results = region(left); R.debrief = region(left);
  R.teams = region(right); R.scores = region(right); R.found = region(right); R.events = region(right);

  const joinUrl = () => appUrl(`/j/${code}`);
  const tvUrl = () => appUrl(`/tv/${code}`);
  const card = (...kids) => h('section', { class: 'card shadow stack' }, ...kids);

  function draw(force = false) {
    if (!view) return;
    const v = view;
    clear(banner).append(connBanner(status) || '');
    const s = (...a) => (force ? Math.random() : JSON.stringify(a));

    R.head.set(s(code, v.admin.tvCount, location.hostname), () => headPanel(v));

    R.progress.set(s(v.phase, v.round, v.active.turnNo, v.pile.remaining, v.admin.startedAt, v.admin.agendaMinutes), () => progressPanel(v));
    R.control.set(s(v.phase, v.round, v.active.team, v.active.turnNo, v.teams.map((t) => t.joined), v.pile.remaining, busy), () => controlPanel(v));
    R.turn.set(s(v.phase, v.active.team, v.active.endsAt, v.active.remainingMs, v.admin.peek?.term, peekOn), () => turnPanel(v));

    if (v.phase === 'lobby') {
      // pendant une modification en cours, on ne reconstruit pas le panneau (sinon on perd les clics rapides)
      if (cfgInflight === 0) R.config.set(s(v.phase, v.settings), () => configPanel(v));
    } else { R.config.set('off', () => null); }

    R.rules.set(s(v.phase, v.round), () => (v.phase === 'round_intro' ? card(roundRules(meta, v.round, { compact: false })) : null));
    R.results.set(s(v.phase, v.result, v.scores), () => (v.phase === 'finished' ? card(finalResults(v, meta)) : null));
    if (v.phase === 'finished') {
      if (selInflight === 0) draftSel = null;
      R.debrief.set(s(v.admin.selectedIds, v.debrief.focus, selInflight, v.admin.debriefTv, v.admin.tvCount), () => debriefManager(v));
    } else R.debrief.set('off', () => null);

    R.teams.set(s(v.teams, v.scores, v.phase), () => teamsPanel(v));
    R.scores.set(s(v.scores, v.round, v.pile, v.phase), () => scoresPanel(v));
    R.found.set(s(v.admin.found.length, v.round, v.phase), () => foundPanel(v));
    R.events.set(s(v.admin.events.map((e) => e.ts + e.type)), () => eventsPanel(v));
  }

  // ------------------------------------------------------------------ panneaux
  function headPanel(v) {
    let qr = null; try { qr = qrSvg(joinUrl(), { label: `QR code pour rejoindre la partie ${code}` }); } catch { /* le lien et le code restent disponibles */ }
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    const tvOn = v.admin.tvCount > 0;
    return h('div', { class: 'stack' },
      h('div', { class: 'topbar', style: { paddingBottom: 0 } }, brand(),
        h('div', { class: 'ctrl' },
          canFullscreen() ? h('button', { class: 'btn ghost sm', onClick: toggleFullscreen }, icon('desktop'), 'Plein écran') : null,
          h('button', { class: 'btn ghost sm', onClick: () => ctx.navigate('/') }, 'Quitter'))),
      h('section', { class: 'card shadow' }, h('div', { class: 'share-grid' },
        h('div', { class: 'stack-sm' }, h('div', { class: 'eyebrow' }, 'Code de partie'), h('div', { class: 'codebig', 'aria-label': `Code ${code.split('').join(' ')}` }, code)),
        h('div', { class: 'stack', style: { flex: 1, minWidth: '300px' } },
          h('div', { class: 'stack-sm' }, h('div', { class: 'eyebrow' }, '1. Lien à envoyer aux deux équipes (principal)'),
            h('div', { class: 'linkbox' }, icon('link'), h('code', null, joinUrl()), h('button', { class: 'btn soft sm', onClick: () => copyText(joinUrl()) }, icon('copy'), 'Copier'))),
          h('div', { class: 'stack-sm' }, h('div', { class: 'eyebrow' }, '2. Écran TV / vidéoprojecteur'),
            h('div', { class: 'linkbox' }, icon('desktop'), h('code', null, tvUrl()), h('button', { class: 'btn soft sm', onClick: () => copyText(tvUrl()) }, icon('copy'), 'Copier')),
            h('div', { class: 'row wrap' },
              h('a', { class: 'btn primary sm', href: tvUrl(), target: '_blank', rel: 'noopener' }, icon('desktop'), 'Ouvrir l\'écran TV'),
              h('span', { class: 'tvstatus small' }, h('span', { class: `dot ${tvOn ? 'on' : 'wait'}` }), tvOn ? `${v.admin.tvCount} écran${v.admin.tvCount > 1 ? 's' : ''} TV connecté${v.admin.tvCount > 1 ? 's' : ''}` : 'Aucun écran TV connecté'))),
          local ? h('div', { class: 'callout pink' }, icon('info'), h('span', { class: 'small' }, 'Vous êtes sur « localhost » : les téléphones ne pourront pas ouvrir ces liens. Utilisez l\'adresse publique du site (GitHub Pages).')) : null),
        qr ? h('div', { class: 'stack-sm', style: { justifyItems: 'center' } }, h('div', { class: 'qrbox' }, qr), h('span', { class: 'xs muted' }, 'QR code (facultatif) : ouvre le lien équipe')) : null)));
  }

  function progressPanel(v) {
    const ag = v.admin.agendaMinutes;
    const total = Object.values(ag).reduce((a, b) => a + b, 0);
    const idx = v.phase === 'lobby' ? 0 : v.phase === 'finished' ? 4 : v.round;
    const steps = [['Accueil', ag.accueil], ['Manche 1', ag.manche1], ['Manche 2', ag.manche2], ['Manche 3', ag.manche3], ['Résultats & débrief', ag.debrief]];
    const elapsed = h('b', { class: 'status-big' });
    bindLive(elapsed, () => { elapsed.textContent = v.admin.startedAt ? mmss(clock.now() - v.admin.startedAt) : '00:00'; });
    const inRound = v.round >= 1 && v.phase !== 'finished';
    return card(
      h('div', { class: 'row between wrap' }, h('h2', null, 'Progression'),
        h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Temps écoulé depuis le démarrage'), elapsed, h('span', { class: 'muted small' }, `/ ${total} min prévues`))),
      h('div', { class: 'stepper-line' }, steps.map(([l, m], i) => h('div', { class: `st ${i < idx ? 'done' : i === idx ? 'on' : ''}` }, h('span', null, `${i < idx ? '✓ ' : ''}${l}`), h('small', null, `${m} min prévues`)))),
      inRound ? h('div', { class: 'grid2' },
        h('div', { class: 'stack-sm' }, h('div', { class: 'row between small' }, h('b', null, `Tours – manche ${v.round}`), h('span', null, `${Math.min(v.active.turnNo, v.active.turnsTotal)}/${v.active.turnsTotal}`)),
          h('div', { class: 'bar light' }, h('i', { style: { transform: `scaleX(${Math.min(1, (['turn_ready', 'turn_running', 'paused'].includes(v.phase) ? v.active.turnNo - 1 : v.active.turnNo) / v.active.turnsTotal)})` } }))),
        h('div', { class: 'stack-sm' }, h('div', { class: 'row between small' }, h('b', null, 'Cartes trouvées dans la manche'), h('span', null, `${v.pile.foundInRound}/${v.pile.total}`)),
          h('div', { class: 'bar light' }, h('i', { style: { transform: `scaleX(${v.pile.foundInRound / v.pile.total})` } })))) : null);
  }

  function controlPanel(v) {
    const both = v.teams.every((t) => t.joined);
    const B = (cls, label, ic, fn, dis = false) => h('button', { class: `btn ${cls}`, disabled: dis || busy, onClick: () => guarded(fn) }, icon(ic), label);
    let title, text, btns = [];
    switch (v.phase) {
      case 'lobby':
        title = 'Salle d\'attente'; text = both ? 'Les deux équipes sont connectées. Vous pouvez démarrer.' : `En attente des équipes… (${v.teams.filter((t) => t.joined).length}/2)`;
        btns = [B('primary lg', 'Démarrer la partie', 'play', () => act('start_game'), !both)]; break;
      case 'round_intro':
        title = `Manche ${v.round} – ${meta.rounds[v.round - 1].title}`; text = 'Les règles s\'affichent sur les deux téléphones. Lancez la manche quand tout le monde est prêt.';
        btns = [B('primary lg', `Lancer la manche ${v.round}`, 'play', () => act('launch_round'))]; break;
      case 'turn_ready':
        title = `Tour ${v.active.turnNo}/${v.active.turnsTotal} – équipe ${v.active.team}`; text = `L'équipe ${v.active.team} peut démarrer depuis son téléphone, ou vous pouvez lancer le chronomètre (${v.active.turnSeconds} s).`;
        btns = [B('primary lg', 'Démarrer le tour', 'play', () => act('start_turn'))]; break;
      case 'turn_running':
        title = `Équipe ${v.active.team} joue`; text = `Tour ${v.active.turnNo}/${v.active.turnsTotal} – manche ${v.round}.`;
        btns = [B('soft', 'Pause', 'pause', () => act('pause')), B('danger', 'Terminer le tour', 'flag', () => ask('Terminer ce tour maintenant ?') && act('end_turn'))]; break;
      case 'paused':
        title = 'Partie en pause'; text = 'Le chronomètre est arrêté, la carte est masquée.';
        btns = [B('primary', 'Reprendre', 'play', () => act('resume')), B('danger', 'Terminer le tour', 'flag', () => ask('Terminer ce tour maintenant ?') && act('end_turn'))]; break;
      case 'round_end':
        title = `Manche ${v.round} terminée`; text = v.round >= 3 ? 'Dernière manche terminée : passez aux résultats finaux.' : 'Les 40 cartes seront remélangées pour la manche suivante.';
        btns = [B('primary lg', v.round >= 3 ? 'Voir les résultats finaux' : `Passer à la manche ${v.round + 1}`, 'next', () => act('next_round'))]; break;
      case 'finished':
        title = 'Partie terminée'; text = 'Présentez les résultats puis le débrief pédagogique ci-dessous.'; break;
      default: title = ''; text = '';
    }
    const extras = [];
    if (v.phase !== 'lobby' && v.phase !== 'finished') extras.push(B('ghost sm', 'Terminer la partie', 'flag', () => ask('Terminer définitivement la partie et afficher les résultats ?') && act('finish')));
    extras.push(B('ghost sm', 'Réinitialiser la partie', 'reset', () => ask('Réinitialiser la partie ? Les scores seront effacés (les équipes connectées sont conservées).') && act('reset')));
    return card(h('div', null, h('div', { class: 'eyebrow' }, 'Pilotage'), h('div', { class: 'status-big', style: { marginTop: '4px' } }, title), h('p', { class: 'muted', style: { marginTop: '4px' } }, text)),
      btns.length ? h('div', { class: 'ctrl' }, btns) : null, h('hr', { class: 'divider' }), h('div', { class: 'ctrl' }, extras));
  }

  function turnPanel(v) {
    if (!['turn_running', 'paused', 'turn_ready'].includes(v.phase)) return null;
    const t = timerText(v, 'timer-xl');
    const peek = v.admin.peek;
    return card(h('div', { class: 'row between wrap' }, h('div', null, h('div', { class: 'eyebrow' }, 'Tour en cours'), h('div', { class: 'row', style: { marginTop: '6px' } }, teamChip(v.active.team), h('span', { class: 'muted' }, `Manche ${v.round} – ${meta.rounds[v.round - 1].title}`))), t),
      v.phase === 'paused' ? h('div', { class: 'info-box' }, 'En pause – temps restant figé.') : null,
      h('div', { class: 'stack-sm' },
        h('div', { class: 'row between' }, h('b', null, 'Carte en tête de pioche'), h('button', { class: 'btn ghost sm', onClick: () => { peekOn = !peekOn; draw(true); } }, icon(peekOn ? 'eyeOff' : 'eye'), peekOn ? 'Masquer' : 'Afficher')),
        peekOn && peek ? h('div', { class: 'peek' }, h('b', null, peek.term), h('div', { class: 'small', style: { opacity: .85 } }, `${peek.family} · ${peek.difficultyLabel}`))
          : h('p', { class: 'small muted' }, 'Masquée par défaut : votre écran est peut-être visible des participants.')));
  }

  function configPanel(v) {
    const lim = meta.limits;
    // État local lié à CE rendu : les boutons ne dépendent d'aucune variable globale remise à zéro entre-temps.
    const cfg = { turnSeconds: v.settings.turnSeconds, turnsPerRound: [...v.settings.turnsPerRound] };
    let chain = Promise.resolve();
    const send = () => {
      const payload = { turnSeconds: cfg.turnSeconds, turnsPerRound: [...cfg.turnsPerRound] };
      cfgInflight++;
      chain = chain.then(() => act('configure', payload)).finally(() => { cfgInflight--; if (cfgInflight === 0) draw(); });
    };
    const stepper = (key, idx, min, max, step, rawUnit) => {
      const fmtU = (n) => (rawUnit === TOURS ? (n > 1 ? ' tours' : ' tour') : rawUnit);
      const get = () => (idx === null ? cfg[key] : cfg[key][idx]);
      const set = (x) => { if (idx === null) cfg[key] = x; else cfg[key][idx] = x; };
      const out = h('output', { 'aria-live': 'polite' }, `${get()}${fmtU(get())}`);
      const upd = (d) => { const nv = Math.min(max, Math.max(min, get() + d)); if (nv === get()) return; set(nv); out.textContent = `${nv}${fmtU(nv)}`; summary(); send(); };
      return h('div', { class: 'stepper' }, h('button', { onClick: () => upd(-step), 'aria-label': 'Diminuer' }, '−'), out, h('button', { onClick: () => upd(step), 'aria-label': 'Augmenter' }, '+'));
    };
    const sum = h('p', { class: 'small muted' });
    const summary = () => { const mins = cfg.turnsPerRound.map((n) => (n * cfg.turnSeconds) / 60); sum.textContent = `Temps de jeu pur : ${mins.map((m) => m.toFixed(1)).join(' + ')} = ${mins.reduce((a, b) => a + b, 0).toFixed(1)} min.`; };
    summary();
    return card(h('div', null, h('h2', null, 'Paramètres de la partie'), h('p', { class: 'small muted' }, 'Modifiables jusqu\'au démarrage.')),
      h('div', { class: 'row between' }, h('label', null, 'Durée d\'un tour'), stepper('turnSeconds', null, lim.turnSecondsMin, 120, 5, ' s')),
      meta.rounds.map((r, i) => h('div', { class: 'row between' }, h('label', null, `Manche ${r.number} – ${r.title}`), stepper('turnsPerRound', i, lim.turnsMin, lim.turnsMax, 1, TOURS))), sum);
  }

  function teamsPanel(v) {
    return card(h('h2', null, 'Appareils connectés'), v.teams.map((t) => {
      const st = !t.joined ? ['wait', 'En attente de connexion'] : t.connected ? ['on', 'Connectée'] : ['off', 'Déconnectée (reconnexion automatique)'];
      return h('div', { class: 'teamline' }, h('span', { class: `dot ${st[0]}` }), h('div', { class: 'meta' }, teamName(t.team), h('div', { class: 'xs muted' }, st[1])),
        h('b', { style: { fontSize: '1.4rem', color: 'var(--navy)' } }, v.scores[t.team].total),
        t.joined ? h('button', { class: 'btn ghost sm', title: 'Libère la place pour un autre téléphone', onClick: () => ask(`Libérer la place de l'équipe ${t.team} ? Le téléphone actuel sera déconnecté.`) && act('release_team', { team: t.team }) }, 'Libérer') : null);
    }));
  }

  function scoresPanel(v) {
    return card(h('h2', null, 'Scores'), scoreboard(v), v.round ? h('p', { class: 'small muted' }, `Manche ${v.round} : ${v.pile.foundInRound} trouvée${v.pile.foundInRound > 1 ? 's' : ''}, ${v.pile.remaining} restante${v.pile.remaining > 1 ? 's' : ''} dans la pioche${v.pile.passedInRound ? `, ${v.pile.passedInRound} déjà passée${v.pile.passedInRound > 1 ? 's' : ''}` : ''}.`) : null);
  }

  function foundPanel(v) {
    const by = [1, 2, 3].map((r) => v.admin.found.filter((f) => f.round === r));
    const total = v.admin.found.length;
    return card(h('div', { class: 'row between' }, h('h2', null, 'Cartes trouvées'), h('span', { class: 'chip' }, `${total} au total`)),
      total === 0 ? h('p', { class: 'muted small' }, 'Aucune carte trouvée pour le moment.') : by.map((list, i) => list.length ? h('details', { open: i + 1 === v.round || v.phase === 'finished' && i === 2 },
        h('summary', { style: { fontWeight: 700, color: 'var(--navy)', cursor: 'pointer', marginBottom: '8px' } }, `Manche ${i + 1} – ${list.length} carte${list.length > 1 ? 's' : ''}`),
        h('div', { class: 'found-list' }, list.map((f) => h('div', { class: 'found-item' }, teamName(f.team), h('b', null, f.term), h('span', { class: 'xs muted' }, f.family))))) : null));
  }

  function eventsPanel(v) {
    const fmt = (e) => { const l = EVENT_LABELS[e.type]; return typeof l === 'function' ? l(e.payload || {}) : (l || e.type); };
    return card(h('h3', null, 'Journal récent'), h('div', { class: 'stack-sm' }, v.admin.events.map((e) => h('div', { class: 'event' }, h('time', null, new Date(e.ts).toLocaleTimeString('fr-FR')), h('span', null, fmt(e))))));
  }

  function debriefManager(v) {
    const cat = v.admin.catalog;
    const selected = () => draftSel || view.admin.selectedIds;
    const save = async (ids) => {
      const order = new Map(cat.map((c, i) => [c.id, i]));
      ids = [...ids].sort((a, b) => order.get(a) - order.get(b));
      draftSel = ids; selInflight++;
      await act('debrief_select', { ids }, { silent: true });
      selInflight--; if (selInflight === 0) { draftSel = null; }
      draw(true);
    };
    const toggle = (id) => { const cur = new Set(selected()); cur.has(id) ? cur.delete(id) : cur.add(id); save(cur); };
    const sel = new Set(selected());
    const cards = v.debrief.cards;
    const f = v.debrief.focus;
    const cur = cards[f];
    return card(
      h('div', null, h('div', { class: 'eyebrow' }, 'Débrief pédagogique'), h('h2', null, 'Choisir les termes à présenter'), h('p', { class: 'small muted' }, 'Les téléphones des équipes affichent cette sélection et suivent le terme que vous présentez.')),
      h('div', { class: `callout ${v.admin.debriefTv ? '' : 'pink'}` }, icon('desktop'), h('div', { class: 'stack-sm', style: { flex: 1 } },
        h('b', null, v.admin.debriefTv ? 'Le débrief est affiché sur l\'écran TV' : 'Le débrief n\'est pas affiché sur l\'écran TV'),
        h('span', { class: 'small muted' }, v.admin.tvCount ? 'Le terme présenté ci-dessous s\'affiche en grand pour toute la salle.' : 'Aucun écran TV n\'est connecté pour l\'instant : ouvrez l\'adresse TV sur le vidéoprojecteur.')),
        h('button', { class: `btn ${v.admin.debriefTv ? 'ghost' : 'primary'} sm`, onClick: () => act('debrief_tv', { visible: !v.admin.debriefTv }) }, icon(v.admin.debriefTv ? 'eyeOff' : 'eye'), v.admin.debriefTv ? 'Masquer sur la TV' : 'Afficher sur la TV')),
      h('div', { class: 'ctrl' },
        h('button', { class: 'btn ghost sm', onClick: () => save(cat.filter((c) => c.discovered).map((c) => c.id)) }, 'Tous les termes découverts'),
        h('button', { class: 'btn ghost sm', onClick: () => save(cat.map((c) => c.id)) }, 'Les 40 termes'),
        h('button', { class: 'btn ghost sm', onClick: () => save([]) }, 'Aucun')),
      h('div', { class: 'sel-grid' }, cat.map((c) => h('button', { class: `sel ${sel.has(c.id) ? 'on' : ''}`, onClick: () => toggle(c.id), 'aria-pressed': sel.has(c.id) },
        h('span', { class: 'box' }, sel.has(c.id) ? '✓' : ''), h('span', null, c.term, h('small', null, `${c.family.split(' ')[0]} · ${c.difficultyLabel}${c.discovered ? '' : ' · non trouvé'}`))))),
      h('hr', { class: 'divider' }),
      cur ? h('div', { class: 'stack' },
        h('div', { class: 'row between' }, h('b', null, `Présentation : ${f + 1}/${cards.length}`),
          h('div', { class: 'ctrl' }, h('button', { class: 'btn soft sm', disabled: f <= 0, onClick: () => act('debrief_focus', { index: f - 1 }) }, icon('prev'), 'Précédent'),
            h('button', { class: 'btn primary sm', disabled: f >= cards.length - 1, onClick: () => act('debrief_focus', { index: f + 1 }) }, 'Suivant', icon('next')))),
        h('div', { class: 'presenter' }, h('div', { class: 'row' }, h('span', { class: 'chip sage' }, cur.family), h('span', { class: 'chip' }, cur.difficultyLabel)), h('h2', null, cur.term),
          h('div', { class: 'blk' }, h('span', null, 'Définition'), cur.definition), h('div', { class: 'blk' }, h('span', null, 'Exemple concret'), cur.example), h('div', { class: 'blk' }, h('span', null, 'Métier associé'), cur.job)))
        : h('p', { class: 'muted' }, 'Sélectionnez au moins un terme pour lancer la présentation.'));
  }

  return { destroy() { live.close(); host.remove(); } };
}
