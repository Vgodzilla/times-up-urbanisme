// Moteur de jeu. Toute la logique (pioche, tours, scores, droits) vit ici, côté serveur.
// Chaque action est traitée de façon synchrone et atomique : validation -> mutation -> transaction SQLite -> diffusion.
import crypto from 'node:crypto';
import { ROUNDS } from './rounds.js';
import { DIFFICULTIES } from '../cards.js';

export class GameError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 symboles, sans I/O/0/1 pour éviter les confusions
const CODE_LENGTH = 5;
const other = (t) => (t === 1 ? 2 : 1);
const OPEN_PHASES = new Set(['turn_running', 'paused']);

function safeEqual(a, b) {
  const A = Buffer.from(String(a ?? ''));
  const B = Buffer.from(String(b ?? ''));
  return A.length === B.length && A.length > 0 && crypto.timingSafeEqual(A, B);
}

export class GameService {
  constructor({ store, cards, config, now = Date.now, randomInt = (n) => crypto.randomInt(n), timers = true, logger = console }) {
    this.store = store;
    this.cards = cards;
    this.config = config;
    this.now = now;
    this.randomInt = randomInt;
    this.useTimers = timers;
    this.log = logger;
    this.cache = new Map();
    this.timerHandles = new Map();
    this.listeners = new Set();
    this.presence = () => ({ 1: false, 2: false, organizer: false, tv: 0 });
    store.seedCards(cards.cards);
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  #emit(code) { for (const fn of this.listeners) { try { fn(code); } catch (e) { this.log.error?.('listener', e); } } }
  emit(code) { this.#emit(code); }

  // ------------------------------------------------------------------ utilitaires
  #shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = this.randomInt(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  #get(code) {
    const key = String(code || '').toUpperCase();
    let g = this.cache.get(key);
    if (!g) {
      g = this.store.loadGame(key);
      if (!g) throw new GameError('not_found', 'Cette partie n\'existe pas. Vérifiez le code.', 404);
      this.cache.set(key, g);
    }
    return g;
  }

  /** Exécute une mutation de façon atomique. En cas d'échec, l'état en mémoire est abandonné et rechargé depuis SQLite. */
  #mutate(G, fn) {
    try {
      const res = this.store.tx(() => {
        const r = fn();
        G.updatedAt = this.now();
        this.store.saveGame(G);
        return r;
      });
      this.#armTimer(G);
      return res;
    } catch (e) {
      this.cache.delete(G.code);
      throw e;
    }
  }

  #event(G, type, payload) { this.store.logEvent(G.code, this.now(), type, payload); }

  normalizeSettings(input = {}, base = this.config.game) {
    const lim = this.config.game.limits;
    const out = {
      turnSeconds: base.turnSeconds,
      turnsPerRound: [...base.turnsPerRound],
      agendaMinutes: { ...(base.agendaMinutes || this.config.game.agendaMinutes) },
    };
    const isInt = (v) => Number.isInteger(v);
    if (input.turnSeconds !== undefined) {
      const v = Number(input.turnSeconds);
      if (!isInt(v) || v < lim.turnSecondsMin || v > lim.turnSecondsMax) {
        throw new GameError('invalid_settings', `La durée d'un tour doit être comprise entre ${lim.turnSecondsMin} et ${lim.turnSecondsMax} secondes.`);
      }
      out.turnSeconds = v;
    }
    if (input.turnsPerRound !== undefined) {
      const arr = input.turnsPerRound;
      if (!Array.isArray(arr) || arr.length !== this.config.game.rounds) throw new GameError('invalid_settings', 'Il faut indiquer un nombre de tours pour chacune des 3 manches.');
      out.turnsPerRound = arr.map((x) => {
        const v = Number(x);
        if (!isInt(v) || v < lim.turnsMin || v > lim.turnsMax) throw new GameError('invalid_settings', `Le nombre de tours par manche doit être compris entre ${lim.turnsMin} et ${lim.turnsMax}.`);
        return v;
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ création / accès
  createGame({ settings } = {}) {
    const normalized = this.normalizeSettings(settings);
    let code = null;
    for (let i = 0; i < 200 && !code; i++) {
      let c = '';
      for (let k = 0; k < CODE_LENGTH; k++) c += CODE_ALPHABET[this.randomInt(CODE_ALPHABET.length)];
      if (!this.store.codeExists(c)) code = c;
    }
    if (!code) throw new GameError('code_exhausted', 'Impossible de générer un code unique.', 500);
    const t = this.now();
    const G = {
      code, createdAt: t, updatedAt: t, startedAt: null, finishedAt: null,
      organizerToken: crypto.randomBytes(18).toString('base64url'),
      phase: 'lobby', settings: normalized, round: 0, turnsPlayed: 0, activeTeam: 1, lastTurnTeam: null,
      turnId: 0, turnEndsAt: null, pausedRemainingMs: null, cardSeq: 0, deck: [], passed: [],
      debrief: { selected: null, focus: 0, tv: false }, teams: { 1: null, 2: null },
    };
    this.store.tx(() => { this.store.insertGame(G); this.#event(G, 'game_created', { settings: normalized }); });
    this.cache.set(code, G);
    return { code, organizerToken: G.organizerToken };
  }

  exists(code) {
    const G = this.#get(code);
    return { code: G.code, phase: G.phase, teams: { 1: { taken: !!G.teams[1] }, 2: { taken: !!G.teams[2] } } };
  }

  authenticate(code, token) {
    let G;
    try { G = this.#get(code); } catch { return null; }
    if (!token) return null;
    if (safeEqual(token, G.organizerToken)) return { role: 'organizer' };
    for (const t of [1, 2]) if (G.teams[t] && safeEqual(token, G.teams[t].token)) return { role: 'team', team: t };
    return null;
  }

  /** Reprise de la main par l'organisateur (mot de passe vérifié par l'appelant). */
  organizerToken(code) { return this.#get(code).organizerToken; }

  join(code, team, token) {
    const G = this.#get(code);
    team = Number(team);
    if (team !== 1 && team !== 2) throw new GameError('bad_request', 'Choisissez l\'équipe 1 ou l\'équipe 2.');
    const slot = G.teams[team];
    if (slot) {
      if (token && safeEqual(token, slot.token)) return { token: slot.token, team, reconnected: true };
      const bothTaken = !!G.teams[1] && !!G.teams[2];
      throw new GameError(bothTaken ? 'game_full' : 'team_taken',
        bothTaken ? 'Les deux équipes sont déjà connectées. Demandez à l\'organisateur de libérer une place.'
          : `L'équipe ${team} est déjà connectée sur un autre téléphone.`, 409);
    }
    const tk = crypto.randomBytes(18).toString('base64url');
    this.store.tx(() => { this.store.claimTeam(G.code, team, tk, this.now()); this.#event(G, 'team_joined', { team }); });
    G.teams[team] = { token: tk, claimedAt: this.now() };
    this.#emit(G.code);
    return { token: tk, team, reconnected: false };
  }

  // ------------------------------------------------------------------ minuteur
  #clearTimer(code) { const h = this.timerHandles.get(code); if (h) { clearTimeout(h); this.timerHandles.delete(code); } }
  #armTimer(G) {
    this.#clearTimer(G.code);
    if (!this.useTimers || G.phase !== 'turn_running' || !G.turnEndsAt) return;
    const delay = Math.max(0, G.turnEndsAt - this.now()) + 20;
    const h = setTimeout(() => this.tick(G.code), delay);
    this.timerHandles.set(G.code, h);
  }

  /** Termine le tour si le temps est écoulé (appelé par le minuteur serveur et avant chaque lecture/action). */
  tick(code) {
    let G;
    try { G = this.#get(code); } catch { return false; }
    if (G.phase === 'turn_running' && G.turnEndsAt != null && this.now() >= G.turnEndsAt) {
      this.#mutate(G, () => this.#endTurn(G, 'timeout'));
      this.#emit(G.code);
      return true;
    }
    if (G.phase === 'turn_running') this.#armTimer(G);
    return false;
  }

  /** Redémarrage du serveur : termine les tours expirés et réarme les minuteurs. */
  recover() {
    for (const code of this.store.activeRunningGames()) this.tick(code);
  }

  shutdown() { for (const c of [...this.timerHandles.keys()]) this.#clearTimer(c); }

  purge(days) { return this.store.purgeOlderThan(this.now() - days * 86400000); }

  // ------------------------------------------------------------------ transitions internes
  #enterRound(G, n) {
    G.round = n;
    G.turnsPlayed = 0;
    G.deck = this.#shuffle(this.cards.cards.map((c) => c.id)); // les 40 cartes, ordre aléatoire neuf
    G.passed = [];
    G.cardSeq++;
    G.phase = 'round_intro';
    this.#event(G, 'round_entered', { round: n });
  }

  #endTurn(G, reason) {
    if (!OPEN_PHASES.has(G.phase)) return;
    const team = G.activeTeam;
    this.store.endTurnRow(G.code, G.turnId, this.now(), reason);
    G.turnsPlayed++;
    G.lastTurnTeam = team;
    G.turnEndsAt = null;
    G.pausedRemainingMs = null;
    G.cardSeq++;
    G.activeTeam = other(team);
    const limit = G.settings.turnsPerRound[G.round - 1];
    G.phase = (G.deck.length === 0 || G.turnsPlayed >= limit) ? 'round_end' : 'turn_ready';
    this.#event(G, 'turn_ended', { turnId: G.turnId, team, reason, next: G.phase });
  }

  #defaultDebrief(G) {
    const discovered = new Set(this.store.foundRows(G.code).map((r) => r.card_id));
    const groups = new Map();
    for (const c of this.cards.cards) {
      if (!discovered.has(c.id)) continue;
      if (!groups.has(c.familyId)) groups.set(c.familyId, []);
      groups.get(c.familyId).push(c);
    }
    for (const list of groups.values()) list.sort((a, b) => DIFFICULTIES[b.difficulty].rank - DIFFICULTIES[a.difficulty].rank || a.order - b.order);
    const picked = [];
    const lists = [...groups.values()];
    for (let i = 0; picked.length < 8 && lists.some((l) => l[i]); i++) {
      for (const l of lists) if (l[i] && picked.length < 8) picked.push(l[i].id);
    }
    return picked;
  }

  #finish(G, reason) {
    if (OPEN_PHASES.has(G.phase)) {
      this.store.endTurnRow(G.code, G.turnId, this.now(), reason);
      G.turnEndsAt = null;
      G.pausedRemainingMs = null;
    }
    G.phase = 'finished';
    G.finishedAt = this.now();
    G.cardSeq++;
    if (!G.debrief.selected) G.debrief = { selected: this.#defaultDebrief(G), focus: 0, tv: false };
    this.#event(G, 'game_finished', { reason });
  }

  // ------------------------------------------------------------------ actions
  act(code, token, type, payload = {}) {
    const G = this.#get(code);
    const auth = this.authenticate(G.code, token);
    if (!auth) throw new GameError('unauthorized', 'Session invalide ou expirée.', 401);
    const wasPlaying = G.phase === 'turn_running' && auth.role === 'team' && auth.team === G.activeTeam;
    this.tick(G.code);
    // Le tour de cette équipe vient d'expirer au moment où l'action arrive : message explicite plutôt que « pas votre tour ».
    if (wasPlaying && G.phase !== 'turn_running' && (type === 'found' || type === 'pass')) {
      throw new GameError('time_over', 'Le temps est écoulé : le tour est terminé.', 409);
    }

    const orgOnly = ['configure', 'start_game', 'launch_round', 'pause', 'resume', 'end_turn', 'next_round', 'finish', 'reset', 'release_team', 'debrief_select', 'debrief_focus', 'debrief_tv'];
    const teamOk = ['start_turn', 'found', 'pass'];
    if (auth.role === 'team' && !teamOk.includes(type)) {
      this.#reject(G, auth, type, 'forbidden');
      throw new GameError('forbidden', 'Action réservée à l\'organisateur.', 403);
    }
    if (auth.role === 'organizer' && !orgOnly.includes(type) && type !== 'start_turn') throw new GameError('bad_request', `Action inconnue : ${type}`);

    const wrongPhase = (msg) => new GameError('wrong_phase', msg || 'Cette action n\'est pas possible à cette étape.', 409);

    switch (type) {
      case 'configure': {
        if (G.phase !== 'lobby') throw wrongPhase('Les paramètres ne sont modifiables qu\'avant le début de la partie.');
        const s = this.normalizeSettings(payload, G.settings);
        this.#mutate(G, () => { G.settings = s; this.#event(G, 'configured', s); });
        break;
      }
      case 'start_game': {
        if (G.phase !== 'lobby') throw wrongPhase();
        if (!G.teams[1] || !G.teams[2]) throw new GameError('teams_missing', 'Les deux équipes doivent être connectées pour démarrer.', 409);
        this.#mutate(G, () => { G.startedAt = this.now(); G.activeTeam = 1; this.#enterRound(G, 1); });
        break;
      }
      case 'launch_round': {
        if (G.phase !== 'round_intro') throw wrongPhase();
        this.#mutate(G, () => { G.phase = 'turn_ready'; this.#event(G, 'round_launched', { round: G.round }); });
        break;
      }
      case 'start_turn': {
        if (G.phase !== 'turn_ready') throw wrongPhase('Le tour ne peut pas être démarré maintenant.');
        if (auth.role === 'team' && auth.team !== G.activeTeam) {
          this.#reject(G, auth, type, 'not_your_turn');
          throw new GameError('not_your_turn', 'Ce n\'est pas le tour de votre équipe.', 403);
        }
        this.#mutate(G, () => {
          G.turnId++;
          G.cardSeq++;
          G.turnEndsAt = this.now() + G.settings.turnSeconds * 1000;
          G.pausedRemainingMs = null;
          G.phase = 'turn_running';
          this.store.insertTurn(G.code, G.turnId, G.round, G.activeTeam, this.now());
          this.#event(G, 'turn_started', { turnId: G.turnId, team: G.activeTeam, by: auth.role });
        });
        break;
      }
      case 'found':
      case 'pass': {
        if (auth.role !== 'team') throw new GameError('forbidden', 'Seule l\'équipe qui joue peut valider ou passer une carte.', 403);
        if (auth.team !== G.activeTeam) {
          this.#reject(G, auth, type, 'not_your_turn');
          throw new GameError('not_your_turn', 'Ce n\'est pas le tour de votre équipe.', 403);
        }
        if (G.phase !== 'turn_running') throw wrongPhase(G.phase === 'paused' ? 'La partie est en pause.' : 'Le tour n\'a pas commencé.');
        if (this.now() >= G.turnEndsAt) throw new GameError('time_over', 'Le temps est écoulé.', 409);
        if (!Number.isInteger(payload.seq) || payload.seq !== G.cardSeq) {
          this.#reject(G, auth, type, 'stale_card');
          throw new GameError('stale_card', 'Cette carte a déjà été traitée.', 409);
        }
        this.#mutate(G, () => {
          const cardId = G.deck[0];
          if (type === 'found') {
            G.deck.shift();
            this.store.insertFound(G.code, G.round, G.turnId, G.activeTeam, cardId, this.now());
            this.store.bumpTurn(G.code, G.turnId, 'found');
            this.#event(G, 'found', { turnId: G.turnId, team: G.activeTeam, cardId });
            if (G.deck.length === 0) { this.#endTurn(G, 'deck_empty'); return; }
          } else {
            G.deck.push(G.deck.shift());
            if (!G.passed.includes(cardId)) G.passed.push(cardId);
            this.store.bumpTurn(G.code, G.turnId, 'pass');
            this.#event(G, 'pass', { turnId: G.turnId, team: G.activeTeam, cardId });
          }
          G.cardSeq++;
        });
        break;
      }
      case 'pause': {
        if (G.phase !== 'turn_running') throw wrongPhase('Aucun tour en cours.');
        this.#mutate(G, () => {
          G.pausedRemainingMs = Math.max(0, G.turnEndsAt - this.now());
          G.turnEndsAt = null;
          G.phase = 'paused';
          G.cardSeq++;
          this.#event(G, 'paused', { remainingMs: G.pausedRemainingMs });
        });
        break;
      }
      case 'resume': {
        if (G.phase !== 'paused') throw wrongPhase('La partie n\'est pas en pause.');
        this.#mutate(G, () => {
          G.turnEndsAt = this.now() + G.pausedRemainingMs;
          G.pausedRemainingMs = null;
          G.phase = 'turn_running';
          G.cardSeq++;
          this.#event(G, 'resumed');
        });
        break;
      }
      case 'end_turn': {
        if (!OPEN_PHASES.has(G.phase)) throw wrongPhase('Aucun tour en cours.');
        this.#mutate(G, () => this.#endTurn(G, 'organizer'));
        break;
      }
      case 'next_round': {
        if (G.phase !== 'round_end') throw wrongPhase('La manche n\'est pas terminée.');
        this.#mutate(G, () => {
          if (G.round >= this.config.game.rounds) this.#finish(G, 'completed');
          else this.#enterRound(G, G.round + 1);
        });
        break;
      }
      case 'finish': {
        if (G.phase === 'lobby') throw wrongPhase('La partie n\'a pas commencé.');
        if (G.phase === 'finished') throw wrongPhase('La partie est déjà terminée.');
        this.#mutate(G, () => this.#finish(G, 'organizer'));
        break;
      }
      case 'reset': {
        this.#mutate(G, () => {
          this.store.resetGameData(G.code);
          Object.assign(G, {
            phase: 'lobby', round: 0, turnsPlayed: 0, activeTeam: 1, lastTurnTeam: null, turnEndsAt: null, pausedRemainingMs: null,
            deck: [], passed: [], startedAt: null, finishedAt: null, debrief: { selected: null, focus: 0, tv: false },
          });
          G.cardSeq++;
          this.#event(G, 'reset');
        });
        break;
      }
      case 'release_team': {
        const t = Number(payload.team);
        if (t !== 1 && t !== 2) throw new GameError('bad_request', 'Équipe inconnue.');
        if (!G.teams[t]) break;
        this.#mutate(G, () => { this.store.releaseTeam(G.code, t); G.teams[t] = null; this.#event(G, 'team_released', { team: t }); });
        break;
      }
      case 'debrief_select': {
        if (G.phase !== 'finished') throw wrongPhase('Le débrief est disponible à la fin de la partie.');
        const ids = Array.isArray(payload.ids) ? payload.ids : null;
        if (!ids || ids.some((id) => !this.cards.byId.has(id)) || new Set(ids).size !== ids.length) throw new GameError('bad_request', 'Sélection invalide.');
        this.#mutate(G, () => { G.debrief = { ...G.debrief, selected: ids, focus: Math.min(G.debrief.focus || 0, Math.max(0, ids.length - 1)) }; });
        break;
      }
      case 'debrief_focus': {
        if (G.phase !== 'finished') throw wrongPhase();
        const n = G.debrief.selected?.length || 0;
        const f = Number(payload.index);
        if (!Number.isInteger(f) || f < 0 || f >= Math.max(1, n)) throw new GameError('bad_request', 'Index invalide.');
        this.#mutate(G, () => { G.debrief.focus = f; });
        break;
      }
      case 'debrief_tv': {
        if (G.phase !== 'finished') throw wrongPhase('Le débrief est disponible à la fin de la partie.');
        if (typeof payload.visible !== 'boolean') throw new GameError('bad_request', 'Valeur « visible » manquante.');
        this.#mutate(G, () => { G.debrief = { ...G.debrief, tv: payload.visible }; });
        break;
      }
      default:
        throw new GameError('bad_request', `Action inconnue : ${type}`);
    }
    this.#emit(G.code);
    return { view: this.view(G.code, token) };
  }

  #reject(G, auth, type, why) {
    try { this.#event(G, 'rejected', { role: auth.role, team: auth.team ?? null, type, why }); } catch { /* journal non bloquant */ }
  }

  // ------------------------------------------------------------------ vues (projection par rôle)
  snapshot(code) {
    const G = this.#get(code);
    const rows = this.store.scoreRows(G.code);
    const scores = { 1: { total: 0, rounds: [0, 0, 0] }, 2: { total: 0, rounds: [0, 0, 0] } };
    for (const r of rows) { scores[r.team].rounds[r.round - 1] = r.n; scores[r.team].total += r.n; }
    const turns = this.store.turnRows(G.code);
    const rounds = [1, 2, 3].map((n) => {
      const ts = turns.filter((t) => t.round === n && t.ended_at);
      return {
        round: n, title: ROUNDS[n - 1].title,
        found: { 1: scores[1].rounds[n - 1], 2: scores[2].rounds[n - 1] },
        total: scores[1].rounds[n - 1] + scores[2].rounds[n - 1],
        turns: ts.length, passes: ts.reduce((a, t) => a + t.passed_count, 0),
        played: ts.length > 0,
      };
    });
    const foundRows = this.store.foundRows(G.code);
    const lt = this.store.lastEndedTurn(G.code);
    const lastTurn = lt && G.phase !== 'lobby' ? {
      turnId: lt.turn_id, round: lt.round, team: lt.team, reason: lt.ended_reason, passed: lt.passed_count,
      found: this.store.foundInTurn(G.code, lt.turn_id).map((id) => ({ id, term: this.cards.byId.get(id).term })),
    } : null;
    return { G, scores, rounds, foundRows, lastTurn };
  }

  view(code, token) {
    const auth = this.authenticate(code, token);
    if (!auth) throw new GameError('unauthorized', 'Session invalide ou expirée.', 401);
    this.tick(code);
    return this.project(this.snapshot(code), auth);
  }

  /** Une seule lecture SQL pour tous les destinataires : utilisé par la diffusion temps réel. */
  projector(code) {
    this.tick(code);
    const snap = this.snapshot(code);
    return (auth) => this.project(snap, auth);
  }

  /**
   * Termes trouvés lors du dernier tour : affichables aux équipes uniquement entre deux tours de la manche en cours
   * (jamais pendant un tour : ces termes peuvent, d'une manche à l'autre, redevenir la carte active).
   */
  #publicLastTurn(G, lastTurn) {
    if (!lastTurn) return null;
    if (G.phase === 'turn_ready' && lastTurn.round === G.round) return lastTurn;
    if (G.phase === 'round_end' && lastTurn.round === G.round) return lastTurn;
    return null;
  }

  tvView(code) {
    this.tick(code);
    return this.projectTv(this.snapshot(code));
  }

  /**
   * Vue PUBLIQUE pour l'écran TV / vidéoprojecteur. Liste blanche stricte : aucune carte (ni active ni à venir),
   * aucun jeton, aucune donnée d'administration, aucune définition tant que l'organisateur ne dévoile pas le débrief.
   */
  projectTv(snap) {
    const { G, scores, rounds, lastTurn } = snap;
    const now = this.now();
    const running = G.phase === 'turn_running';
    const turnSeconds = G.settings.turnSeconds;
    const limit = G.round ? G.settings.turnsPerRound[G.round - 1] : 0;
    const pres = this.presence(G.code);
    const view = {
      v: 1, role: 'tv', serverNow: now, code: G.code, phase: G.phase, round: G.round,
      settings: { turnSeconds, turnsPerRound: G.settings.turnsPerRound },
      teams: [1, 2].map((t) => ({ team: t, joined: !!G.teams[t], connected: !!pres[t] })),
      active: {
        team: G.activeTeam, turnSeconds, turnsTotal: limit,
        turnNo: G.phase === 'turn_ready' || OPEN_PHASES.has(G.phase) ? G.turnsPlayed + 1 : G.turnsPlayed,
        endsAt: running ? G.turnEndsAt : null,
        remainingMs: running ? Math.max(0, G.turnEndsAt - now) : G.phase === 'paused' ? G.pausedRemainingMs : G.phase === 'turn_ready' ? turnSeconds * 1000 : null,
      },
      scores,
      pile: { foundInRound: this.cards.cards.length - G.deck.length, total: this.cards.cards.length },
      lastTurn: G.phase === 'turn_ready' && lastTurn?.round === G.round
        ? { team: lastTurn.team, passed: lastTurn.passed, found: lastTurn.found.map((f) => ({ term: f.term })) } : null,
      rounds: ['round_end', 'finished'].includes(G.phase) ? rounds : undefined,
    };
    if (G.phase === 'finished') {
      const t1 = scores[1].total, t2 = scores[2].total;
      view.result = { totals: { 1: t1, 2: t2 }, winner: t1 === t2 ? null : t1 > t2 ? 1 : 2, draw: t1 === t2, cardsFound: t1 + t2 };
      const sel = G.debrief.selected || [];
      const c = G.debrief.tv ? this.cards.byId.get(sel[G.debrief.focus]) : null;
      view.debrief = { visible: !!c, index: G.debrief.focus, total: sel.length,
        card: c ? { term: c.term, family: c.family, familyIcon: c.familyIcon, difficultyLabel: c.difficultyLabel, definition: c.definition, example: c.example, job: c.job } : null };
    }
    return view;
  }

  project(snap, auth) {
    const { G, scores, rounds, foundRows, lastTurn } = snap;
    const now = this.now();
    const running = G.phase === 'turn_running';
    const turnSeconds = G.settings.turnSeconds;
    const limit = G.round ? G.settings.turnsPerRound[G.round - 1] : 0;
    const pres = this.presence(G.code);
    const view = {
      v: 1, serverNow: now, code: G.code, phase: G.phase, round: G.round,
      me: auth.role === 'organizer' ? { role: 'organizer' } : { role: 'team', team: auth.team },
      settings: { turnSeconds, turnsPerRound: G.settings.turnsPerRound },
      teams: [1, 2].map((t) => ({ team: t, joined: !!G.teams[t], connected: !!pres[t] })),
      active: {
        team: G.activeTeam, turnId: G.turnId, turnSeconds, turnsTotal: limit,
        turnNo: G.phase === 'turn_ready' || OPEN_PHASES.has(G.phase) ? G.turnsPlayed + 1 : G.turnsPlayed,
        endsAt: running ? G.turnEndsAt : null,
        remainingMs: running ? Math.max(0, G.turnEndsAt - now) : G.phase === 'paused' ? G.pausedRemainingMs : G.phase === 'turn_ready' ? turnSeconds * 1000 : null,
      },
      scores,
      pile: { remaining: G.deck.length, total: this.cards.cards.length, foundInRound: this.cards.cards.length - G.deck.length, passedInRound: G.passed.length },
      lastTurn: auth.role === 'organizer' ? lastTurn : this.#publicLastTurn(G, lastTurn),
      rounds: ['round_end', 'finished'].includes(G.phase) || auth.role === 'organizer' ? rounds : undefined,
    };

    // La carte active n'est transmise qu'au téléphone de l'équipe dont c'est le tour, et seulement pendant le tour.
    if (auth.role === 'team' && auth.team === G.activeTeam && running && G.deck.length) {
      const c = this.cards.byId.get(G.deck[0]);
      view.card = { seq: G.cardSeq, term: c.term, family: c.family, familyIcon: c.familyIcon, difficulty: c.difficulty, difficultyLabel: c.difficultyLabel };
    }

    if (G.phase === 'finished') {
      const t1 = scores[1].total, t2 = scores[2].total;
      view.result = { totals: { 1: t1, 2: t2 }, winner: t1 === t2 ? null : t1 > t2 ? 1 : 2, draw: t1 === t2,
        cardsFound: t1 + t2, distinctFound: new Set(foundRows.map((r) => r.card_id)).size,
        passes: rounds.reduce((a, r) => a + r.passes, 0), turns: rounds.reduce((a, r) => a + r.turns, 0) };
      const sel = G.debrief.selected || [];
      view.debrief = { focus: G.debrief.focus, cards: sel.map((id) => this.cards.byId.get(id)).filter(Boolean).map(({ id, term, family, familyIcon, difficulty, difficultyLabel, definition, example, job }) => ({ id, term, family, familyIcon, difficulty, difficultyLabel, definition, example, job })) };
    }

    if (auth.role === 'organizer') {
      const head = G.deck.length && ['round_intro', 'turn_ready', 'turn_running', 'paused'].includes(G.phase) ? this.cards.byId.get(G.deck[0]) : null;
      view.admin = {
        createdAt: G.createdAt, startedAt: G.startedAt, finishedAt: G.finishedAt,
        agendaMinutes: G.settings.agendaMinutes, organizerConnected: !!pres.organizer, tvCount: pres.tv || 0, debriefTv: !!G.debrief.tv,
        peek: head ? { term: head.term, family: head.family, difficultyLabel: head.difficultyLabel } : null,
        found: foundRows.map((r) => { const c = this.cards.byId.get(r.card_id); return { round: r.round, turnId: r.turn_id, team: r.team, id: c.id, term: c.term, family: c.family }; }),
        events: this.store.recentEvents(G.code, 12),
      };
      if (G.phase === 'finished') {
        const disc = new Set(foundRows.map((r) => r.card_id));
        view.admin.catalog = this.cards.cards.map((c) => ({ id: c.id, term: c.term, family: c.family, familyId: c.familyId, difficulty: c.difficulty, difficultyLabel: c.difficultyLabel, discovered: disc.has(c.id) }));
        view.admin.selectedIds = G.debrief.selected || [];
      }
    }
    return view;
  }
}
