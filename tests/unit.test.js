// Tests unitaires du moteur de jeu (horloge simulée, aucun réseau).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeService, readyGame, startFirstTurn, cards, tmpDb } from './helpers.js';
import { GameError } from '../server/game/service.js';

const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof GameError && e.code === code, `attendu : ${code}`);
const cur = (env, g, team = 1) => env.svc.view(g.code, g.tok[team]).card;
const found = (env, g, team = 1) => env.svc.act(g.code, g.tok[team], 'found', { seq: cur(env, g, team).seq }).view;
const pass = (env, g, team = 1) => env.svc.act(g.code, g.tok[team], 'pass', { seq: cur(env, g, team).seq }).view;
const peek = (env, g) => env.svc.view(g.code, g.org).admin.peek?.term;

// ---------------------------------------------------------------- données
test('cartes : exactement 40 cartes, 8 familles de 5, niveaux conformes au cahier des charges', () => {
  assert.equal(cards.cards.length, 40);
  assert.equal(cards.families.length, 8);
  for (const f of cards.families) assert.equal(cards.cards.filter((c) => c.familyId === f.id).length, 5, f.label);
  const expected = {
    1: ['Écoquartier', 'facile'], 2: ['PLU', 'intermediaire'], 3: ['ZAN', 'expert'], 4: ['Densification urbaine', 'intermediaire'], 5: ['Friche industrielle', 'facile'],
    6: ['Zone humide', 'facile'], 7: ['Trame verte et bleue', 'intermediaire'], 8: ['Biodiversité', 'facile'], 9: ['Artificialisation des sols', 'intermediaire'], 10: ['Réserve naturelle', 'facile'],
    11: ['Piste cyclable', 'facile'], 12: ['Mobilité douce', 'facile'], 13: ['Tramway', 'facile'], 14: ['Intermodalité', 'intermediaire'], 15: ['Mobilité inclusive', 'expert'],
    16: ['Logement social', 'facile'], 17: ['Réhabilitation', 'intermediaire'], 18: ['Habitat participatif', 'intermediaire'], 19: ['Étalement urbain', 'intermediaire'], 20: ['Espace public', 'facile'],
    21: ['SIG', 'expert'], 22: ['Cartographie', 'facile'], 23: ['Littoral', 'facile'], 24: ['Échelle cartographique', 'intermediaire'], 25: ['Zonage', 'intermediaire'],
    26: ['Inondation', 'facile'], 27: ['Îlot de chaleur urbain', 'intermediaire'], 28: ['Submersion marine', 'intermediaire'], 29: ['Adaptation climatique', 'intermediaire'], 30: ['Retrait-gonflement des argiles', 'expert'],
    31: ['Concertation', 'facile'], 32: ['Enquête publique', 'intermediaire'], 33: ['Budget participatif', 'facile'], 34: ['Réunion publique', 'facile'], 35: ['Démocratie participative', 'intermediaire'],
    36: ['Urbaniste', 'facile'], 37: ['Géomaticien', 'intermediaire'], 38: ['Paysagiste concepteur', 'intermediaire'], 39: ['Chargé de mission environnement', 'intermediaire'], 40: ['Chef de projet aménagement', 'intermediaire'],
  };
  for (const [n, [term, diff]] of Object.entries(expected)) {
    const c = cards.byId.get(`C${String(n).padStart(2, '0')}`);
    assert.equal(c.term, term, `carte ${n}`);
    assert.equal(c.difficulty, diff, `difficulté carte ${n}`);
    for (const k of ['definition', 'example', 'job', 'family']) assert.ok(c[k].length > 10 || k === 'job', `${k} carte ${n}`);
  }
});

// ---------------------------------------------------------------- 1-4 : création, code, connexion
test('1-2. création de partie et codes uniques', () => {
  const env = makeService();
  const codes = new Set();
  for (let i = 0; i < 400; i++) {
    const g = env.svc.createGame();
    assert.match(g.code, /^[A-HJ-NP-Z2-9]{5}$/);
    assert.ok(g.organizerToken.length >= 20);
    codes.add(g.code);
  }
  assert.equal(codes.size, 400, 'aucun doublon');
  const g = env.svc.createGame();
  assert.equal(env.svc.view(g.code, g.organizerToken).phase, 'lobby');
});

test('3-4. deux équipes se connectent, un troisième téléphone est refusé', () => {
  const env = makeService();
  const g = env.svc.createGame();
  const a = env.svc.join(g.code, 1);
  throwsCode(() => env.svc.join(g.code, 1), 'team_taken');       // autre téléphone, même équipe
  const b = env.svc.join(g.code, 2);
  assert.notEqual(a.token, b.token);
  throwsCode(() => env.svc.join(g.code, 1), 'game_full');        // troisième téléphone
  throwsCode(() => env.svc.join(g.code, 2, 'jeton-inventé'), 'game_full');
  throwsCode(() => env.svc.join('ZZZZZ', 1), 'not_found');
  throwsCode(() => env.svc.join(g.code, 3), 'bad_request');
  const v = env.svc.view(g.code, a.token);
  assert.deepEqual(v.teams.map((t) => t.joined), [true, true]);
  // un jeton d'une équipe ne permet pas de prendre la place de l'autre
  throwsCode(() => env.svc.join(g.code, 2, a.token), 'game_full');
});

test('16. reconnexion d\'un téléphone avec son jeton : même équipe, aucune nouvelle équipe créée', () => {
  const env = makeService();
  const g = readyGame(env);
  const r = env.svc.join(g.code, 1, g.t1);
  assert.equal(r.reconnected, true);
  assert.equal(r.token, g.t1);
  assert.equal(env.svc.view(g.code, g.t1).me.team, 1);
});

test('libération d\'une place par l\'organisateur : l\'ancien jeton est invalidé, un nouveau téléphone peut entrer', () => {
  const env = makeService();
  const g = readyGame(env);
  env.svc.act(g.code, g.org, 'release_team', { team: 2 });
  throwsCode(() => env.svc.view(g.code, g.t2), 'unauthorized');
  const n = env.svc.join(g.code, 2);
  assert.notEqual(n.token, g.t2);
});

test('autorisations : une équipe ne peut pas piloter, un inconnu est rejeté', () => {
  const env = makeService();
  const g = readyGame(env);
  throwsCode(() => env.svc.act(g.code, g.t1, 'start_game'), 'forbidden');
  throwsCode(() => env.svc.act(g.code, g.t1, 'reset'), 'forbidden');
  throwsCode(() => env.svc.act(g.code, 'xxx', 'start_game'), 'unauthorized');
  throwsCode(() => env.svc.act(g.code, g.org, 'inconnue'), 'bad_request');
});

test('démarrage impossible sans les deux équipes', () => {
  const env = makeService();
  const g = env.svc.createGame();
  env.svc.join(g.code, 1);
  throwsCode(() => env.svc.act(g.code, g.organizerToken, 'start_game'), 'teams_missing');
});

// ---------------------------------------------------------------- 5-10 : pioche
test('5. attribution : seule l\'équipe active reçoit la carte, et uniquement pendant le tour', () => {
  const env = makeService();
  const g = readyGame(env);
  env.svc.act(g.code, g.org, 'start_game');
  assert.equal(env.svc.view(g.code, g.t1).card, undefined, 'pas de carte en intro de manche');
  env.svc.act(g.code, g.org, 'launch_round');
  assert.equal(env.svc.view(g.code, g.t1).card, undefined, 'pas de carte avant le démarrage du tour');
  const v = env.svc.act(g.code, g.t1, 'start_turn').view;
  assert.ok(v.card.term && Number.isInteger(v.card.seq) && v.card.family && v.card.difficulty);
  assert.equal(v.card.term, peek(env, g), 'la carte active est la tête de pioche');
  assert.equal(env.svc.view(g.code, g.t2).card, undefined, 'l\'autre équipe ne voit rien');
});

test('5b. aucune fuite : la carte active (ni les suivantes) n\'apparaît jamais dans la vue de l\'équipe inactive', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  for (let i = 0; i < 12; i++) {
    const term = cur(env, g, 1).term;
    const raw2 = JSON.stringify(env.svc.view(g.code, g.t2));
    assert.ok(!raw2.includes(term), `fuite de « ${term} »`);
    assert.ok(!raw2.includes('definition'), 'pas de définition envoyée pendant le jeu');
    if (i % 3 === 2) pass(env, g, 1); else found(env, g, 1);
  }
  env.svc.act(g.code, g.org, 'pause');
  assert.equal(env.svc.view(g.code, g.t1).card, undefined, 'carte masquée en pause');
  env.svc.act(g.code, g.org, 'resume');
  env.svc.act(g.code, g.org, 'end_turn');
  const head = peek(env, g);
  assert.ok(!JSON.stringify(env.svc.view(g.code, g.t1)).includes(head) || head === undefined || !JSON.stringify(env.svc.view(g.code, g.t1)).includes(`"term":"${head}"`), 'la carte non résolue reste secrète entre deux tours');
  assert.equal(env.svc.view(g.code, g.t1).card, undefined);
});

test('6-7. validation d\'une carte : +1 point, retrait de la pioche, aucun doublon avant épuisement', () => {
  const env = makeService({ seedRng: 42 });
  const g = readyGame(env, { turnSeconds: 300 });
  startFirstTurn(env, g);
  const seen = [];
  for (let i = 0; i < 39; i++) {
    const t = cur(env, g, 1).term;
    assert.ok(!seen.includes(t), `doublon : ${t}`);
    seen.push(t);
    const v = found(env, g, 1);
    assert.equal(v.scores[1].total, i + 1);
    assert.equal(v.pile.remaining, 39 - i);
  }
  assert.equal(seen.length, 39);
  assert.equal(env.svc.view(g.code, g.org).scores[2].total, 0);
});

test('8-9. carte passée : aucun point, replacée en fin de pioche', () => {
  const env = makeService({ seedRng: 7 });
  const g = readyGame(env, { turnSeconds: 300 });
  startFirstTurn(env, g);
  const first = peek(env, g);
  const v = pass(env, g, 1);
  assert.equal(v.scores[1].total, 0);
  assert.equal(v.pile.remaining, 40, 'la carte reste dans la pioche');
  assert.notEqual(peek(env, g), first);
  // 39 passes de plus (40 au total = un tour complet de pioche) : la première carte revient en tête
  for (let i = 0; i < 39; i++) pass(env, g, 1);
  assert.equal(peek(env, g), first, 'après un tour complet de pioche, la carte passée en premier revient');
  // et la dernière carte ne peut plus être « trouvée » deux fois
  assert.equal(env.svc.view(g.code, g.org).scores[1].total, 0);
});

test('10. calcul des scores : par équipe, par manche, total', () => {
  const env = makeService();
  const g = readyGame(env, { turnSeconds: 45, turnsPerRound: [2, 2, 2] });
  startFirstTurn(env, g);
  found(env, g, 1); found(env, g, 1); found(env, g, 1);
  env.svc.act(g.code, g.org, 'end_turn');
  env.svc.act(g.code, g.t2, 'start_turn');
  found(env, g, 2);
  const v = env.svc.act(g.code, g.org, 'end_turn').view;
  assert.equal(v.phase, 'round_end');
  assert.deepEqual(v.scores[1], { total: 3, rounds: [3, 0, 0] });
  assert.deepEqual(v.scores[2], { total: 1, rounds: [1, 0, 0] });
  assert.equal(v.rounds[0].total, 4);
});

// ---------------------------------------------------------------- 11-14 : chronomètre, alternance, manches
test('11. fin du chronomètre : le serveur arrête le tour, sauvegarde les points et refuse les actions tardives', () => {
  const env = makeService();
  const g = readyGame(env);
  const v0 = startFirstTurn(env, g);
  assert.equal(v0.active.endsAt - env.clock.t, 45000, 'heure de fin = maintenant + 45 s (horodatage serveur)');
  found(env, g, 1);
  const headBefore = peek(env, g);
  env.advance(44000);
  assert.equal(env.svc.view(g.code, g.t1).phase, 'turn_running');
  const seq = cur(env, g, 1).seq;
  env.advance(1001);
  throwsCode(() => env.svc.act(g.code, g.t1, 'found', { seq }), 'time_over');  // le tour est clos au moment où l'action arrive
  const v = env.svc.view(g.code, g.org);
  assert.equal(v.phase, 'turn_ready');
  assert.equal(v.scores[1].total, 1, 'le point du tour est conservé');
  assert.equal(v.lastTurn.reason, 'timeout');
  assert.equal(v.lastTurn.found.length, 1);
  assert.equal(peek(env, g), headBefore, 'la carte non résolue reste en tête de pioche');
});

test('12. alternance des équipes', () => {
  const env = makeService();
  const g = readyGame(env, { turnSeconds: 10, turnsPerRound: [4, 2, 2] });
  startFirstTurn(env, g);
  const order = [1];
  for (let i = 0; i < 3; i++) {
    env.advance(10001);
    const v = env.svc.view(g.code, g.org);
    assert.equal(v.phase, 'turn_ready');
    order.push(v.active.team);
    env.svc.act(g.code, g.tok[v.active.team], 'start_turn');
  }
  assert.deepEqual(order, [1, 2, 1, 2]);
});

test('13-14. manche suivante : 40 cartes remélangées, mêmes termes, scores conservés', () => {
  const env = makeService({ seedRng: 99 });
  const g = readyGame(env, { turnSeconds: 300, turnsPerRound: [1, 1, 1] });
  startFirstTurn(env, g);
  const r1 = [];
  for (let i = 0; i < 40; i++) { r1.push(cur(env, g, 1).term); found(env, g, 1); }   // vide la pioche : fin de tour et de manche
  let v = env.svc.view(g.code, g.org);
  assert.equal(v.phase, 'round_end');
  assert.equal(v.lastTurn.reason, 'deck_empty');
  assert.equal(new Set(r1).size, 40);
  assert.equal(v.scores[1].total, 40);

  v = env.svc.act(g.code, g.org, 'next_round').view;
  assert.equal(v.phase, 'round_intro');
  assert.equal(v.round, 2);
  assert.equal(v.pile.remaining, 40, 'pioche reconstituée');
  assert.equal(v.scores[1].total, 40, 'scores conservés');
  env.svc.act(g.code, g.org, 'launch_round');
  const t = env.svc.view(g.code, g.org).active.team;
  assert.equal(t, 2, 'l\'alternance continue d\'une manche à l\'autre');
  env.svc.act(g.code, g.tok[t], 'start_turn');
  const r2 = [];
  for (let i = 0; i < 40; i++) { r2.push(cur(env, g, t).term); found(env, g, t); }
  assert.deepEqual([...r2].sort(), [...r1].sort(), 'mêmes 40 termes');
  assert.notDeepEqual(r2, r1, 'ordre différent (nouveau mélange)');
  assert.equal(env.svc.view(g.code, g.org).scores[2].rounds[1], 40);
});

test('la manche se termine aussi quand le nombre de tours est atteint', () => {
  const env = makeService();
  const g = readyGame(env, { turnSeconds: 10, turnsPerRound: [2, 2, 2] });
  startFirstTurn(env, g);
  env.advance(10001); env.svc.act(g.code, g.t2, 'start_turn'); env.advance(10001);
  const v = env.svc.view(g.code, g.org);
  assert.equal(v.phase, 'round_end');
  assert.equal(v.round, 1);
});

test('pause / reprise : le temps restant est conservé et la carte masquée', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  env.advance(15000);
  let v = env.svc.act(g.code, g.org, 'pause').view;
  assert.equal(v.phase, 'paused');
  assert.equal(v.active.remainingMs, 30000);
  env.advance(600000);                                   // longue pause : aucun effet
  assert.equal(env.svc.view(g.code, g.org).phase, 'paused');
  throwsCode(() => env.svc.act(g.code, g.t1, 'found', { seq: 1 }), 'wrong_phase');
  v = env.svc.act(g.code, g.org, 'resume').view;
  assert.equal(v.active.endsAt - env.clock.t, 30000);
});

// ---------------------------------------------------------------- 19-20 : protections
test('19. validation par l\'équipe inactive refusée, sans effet sur les scores', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  for (const type of ['found', 'pass']) throwsCode(() => env.svc.act(g.code, g.t2, type, { seq: cur(env, g, 1).seq }), 'not_your_turn');
  throwsCode(() => env.svc.act(g.code, g.t2, 'start_turn'), 'wrong_phase');   // un tour est déjà en cours
  const v = env.svc.view(g.code, g.org);
  assert.equal(v.scores[1].total + v.scores[2].total, 0);
  assert.equal(v.pile.remaining, 40);
  assert.ok(v.admin.events.some((e) => e.type === 'rejected'), 'tentative tracée dans le journal');
});

test('19b. actions hors phase : aucune action de jeu avant le tour', () => {
  const env = makeService();
  const g = readyGame(env);
  throwsCode(() => env.svc.act(g.code, g.t1, 'found', { seq: 0 }), 'wrong_phase');
  env.svc.act(g.code, g.org, 'start_game');
  throwsCode(() => env.svc.act(g.code, g.t1, 'start_turn'), 'wrong_phase');
  env.svc.act(g.code, g.org, 'launch_round');
  throwsCode(() => env.svc.act(g.code, g.t1, 'found', { seq: 0 }), 'wrong_phase');
});

test('20. double validation / double clic : un seul point, la seconde requête est refusée', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  const seq = cur(env, g, 1).seq;
  const first = cur(env, g, 1).term;
  env.svc.act(g.code, g.t1, 'found', { seq });
  throwsCode(() => env.svc.act(g.code, g.t1, 'found', { seq }), 'stale_card');
  throwsCode(() => env.svc.act(g.code, g.t1, 'pass', { seq }), 'stale_card');
  throwsCode(() => env.svc.act(g.code, g.t1, 'found', {}), 'stale_card');
  const v = env.svc.view(g.code, g.org);
  assert.equal(v.scores[1].total, 1);
  assert.equal(v.pile.remaining, 39);
  assert.notEqual(peek(env, g), first);
});

test('la contrainte SQL interdit de trouver deux fois la même carte dans une manche', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  found(env, g, 1);
  const id = env.svc.view(g.code, g.org).admin.found[0].id;
  assert.throws(() => env.store.insertFound(g.code, 1, 1, 1, id, 0), /UNIQUE/);
});

// ---------------------------------------------------------------- réglages
test('paramètres : valeurs par défaut, modification en salle d\'attente seulement, validation', () => {
  const env = makeService();
  const g = readyGame(env);
  let v = env.svc.view(g.code, g.org);
  assert.equal(v.settings.turnSeconds, 45);
  assert.deepEqual(v.settings.turnsPerRound, [10, 8, 8]);
  v = env.svc.act(g.code, g.org, 'configure', { turnSeconds: 30, turnsPerRound: [6, 5, 4] }).view;
  assert.equal(v.settings.turnSeconds, 30);
  throwsCode(() => env.svc.act(g.code, g.org, 'configure', { turnSeconds: 1 }), 'invalid_settings');
  throwsCode(() => env.svc.act(g.code, g.org, 'configure', { turnsPerRound: [1, 2] }), 'invalid_settings');
  throwsCode(() => env.svc.act(g.code, g.org, 'configure', { turnSeconds: 'abc' }), 'invalid_settings');
  env.svc.act(g.code, g.org, 'start_game');
  throwsCode(() => env.svc.act(g.code, g.org, 'configure', { turnSeconds: 20 }), 'wrong_phase');
});

// ---------------------------------------------------------------- 21-22 : fin de partie, débrief
function playFullGame(env, g, { scoreTeam1 = 3, scoreTeam2 = 3 } = {}) {
  env.svc.act(g.code, g.org, 'start_game');
  for (let r = 1; r <= 3; r++) {
    env.svc.act(g.code, g.org, 'launch_round');
    for (let k = 0; k < 2; k++) {
      const t = env.svc.view(g.code, g.org).active.team;
      env.svc.act(g.code, g.tok[t], 'start_turn');
      const n = t === 1 ? scoreTeam1 : scoreTeam2;
      for (let i = 0; i < n; i++) found(env, g, t);
      env.advance(60000);
    }
    assert.equal(env.svc.view(g.code, g.org).phase, 'round_end');
    env.svc.act(g.code, g.org, 'next_round');
  }
}

test('21-22. fin de partie : résultats, égalité sans gagnant, débrief avec définitions', () => {
  const env = makeService();
  const g = readyGame(env, { turnsPerRound: [2, 2, 2] });
  playFullGame(env, g, { scoreTeam1: 3, scoreTeam2: 3 });
  const before = env.svc.view(g.code, g.t1);
  assert.equal(before.phase, 'finished');
  const v = env.svc.view(g.code, g.t1);
  assert.equal(v.result.draw, true);
  assert.equal(v.result.winner, null, 'aucun gagnant désigné en cas d\'égalité');
  assert.deepEqual(v.result.totals, { 1: 9, 2: 9 });
  assert.equal(v.result.cardsFound, 18);
  assert.equal(v.rounds.length, 3);
  // débrief : sélection par défaut parmi les termes découverts, avec définition + exemple + métier
  assert.ok(v.debrief.cards.length > 0 && v.debrief.cards.length <= 8);
  for (const c of v.debrief.cards) for (const k of ['term', 'definition', 'example', 'job']) assert.ok(c[k]);
  // l'organisateur choisit les termes ; la sélection se propage aux équipes
  const ids = ['C03', 'C21', 'C30'];
  env.svc.act(g.code, g.org, 'debrief_select', { ids });
  const v2 = env.svc.view(g.code, g.t2);
  assert.deepEqual(v2.debrief.cards.map((c) => c.id), ids);
  env.svc.act(g.code, g.org, 'debrief_focus', { index: 2 });
  assert.equal(env.svc.view(g.code, g.t1).debrief.focus, 2);
  throwsCode(() => env.svc.act(g.code, g.org, 'debrief_select', { ids: ['C99'] }), 'bad_request');
  throwsCode(() => env.svc.act(g.code, g.org, 'debrief_focus', { index: 9 }), 'bad_request');
  assert.equal(env.svc.view(g.code, g.org).admin.catalog.length, 40);
});

test('21b. fin de partie : une équipe gagne', () => {
  const env = makeService();
  const g = readyGame(env, { turnsPerRound: [2, 2, 2] });
  playFullGame(env, g, { scoreTeam1: 5, scoreTeam2: 2 });
  const v = env.svc.view(g.code, g.t2);
  assert.equal(v.result.winner, 1);
  assert.equal(v.result.draw, false);
});

test('le débrief (définitions) n\'est jamais transmis pendant la partie', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  for (const tok of [g.t1, g.t2, g.org]) {
    const raw = JSON.stringify(env.svc.view(g.code, tok));
    assert.ok(!raw.includes('"definition"') && !raw.includes('"example"'), 'pas de définition en cours de jeu');
  }
});

test('« terminer la partie » en plein tour clôt le tour et affiche les résultats', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  found(env, g, 1);
  const v = env.svc.act(g.code, g.org, 'finish').view;
  assert.equal(v.phase, 'finished');
  assert.equal(v.result.totals[1], 1);
  assert.equal(v.admin.found.length, 1);
});

test('réinitialisation : scores effacés, équipes conservées, nouvelle partie possible', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  found(env, g, 1); found(env, g, 1);
  const v = env.svc.act(g.code, g.org, 'reset').view;
  assert.equal(v.phase, 'lobby');
  assert.equal(v.scores[1].total, 0);
  assert.deepEqual(v.teams.map((t) => t.joined), [true, true]);
  assert.equal(env.svc.view(g.code, g.t1).me.team, 1, 'les jetons restent valides');
  startFirstTurn(env, g);
  assert.equal(env.svc.view(g.code, g.org).pile.remaining, 40);
});

// ---------------------------------------------------------------- 15, 18 : persistance
test('15-18. persistance SQLite : scores, pioche, tour en cours et équipes survivent à un redémarrage du serveur', () => {
  const dbPath = tmpDb();
  let env = makeService({ dbPath, seedRng: 5 });
  const g = readyGame(env);
  startFirstTurn(env, g);
  found(env, g, 1); found(env, g, 1); pass(env, g, 1);
  const head = peek(env, g);
  const before = env.svc.view(g.code, g.org);
  env.store.close();

  // « redémarrage » : nouveau service, même fichier, même heure
  const env2 = makeService({ dbPath, start: env.clock.t + 5000 });
  const after = env2.svc.view(g.code, g.org);
  assert.equal(after.phase, 'turn_running');
  assert.deepEqual(after.scores, before.scores);
  assert.equal(after.pile.remaining, before.pile.remaining);
  assert.equal(after.admin.peek.term, head, 'ordre de la pioche conservé');
  assert.equal(after.active.endsAt, before.active.endsAt, 'heure de fin de tour conservée');
  assert.equal(env2.svc.view(g.code, g.t1).me.team, 1, 'jeton équipe 1 toujours valide');
  assert.equal(env2.svc.join(g.code, 2, g.t2).reconnected, true);
  // la partie continue normalement
  const seq = env2.svc.view(g.code, g.t1).card.seq;
  const v = env2.svc.act(g.code, g.t1, 'found', { seq }).view;
  assert.equal(v.scores[1].total, 3);
  env2.store.close();

  // redémarrage tardif : le tour a expiré pendant l'arrêt, il est clos au retour
  const env3 = makeService({ dbPath, start: env.clock.t + 120000 });
  env3.svc.recover();
  const late = env3.svc.view(g.code, g.org);
  assert.equal(late.phase, 'turn_ready');
  assert.equal(late.active.team, 2);
  assert.equal(late.scores[1].total, 3);
  env3.store.close();
});

test('une mutation qui échoue ne laisse aucun état partiel', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  const before = env.svc.view(g.code, g.org);
  const orig = env.store.insertFound.bind(env.store);
  env.store.insertFound = () => { throw new Error('panne simulée'); };
  assert.throws(() => env.svc.act(g.code, g.t1, 'found', { seq: cur(env, g, 1).seq }), /panne/);
  env.store.insertFound = orig;
  const after = env.svc.view(g.code, g.org);
  assert.equal(after.scores[1].total, before.scores[1].total);
  assert.equal(after.pile.remaining, before.pile.remaining);
  assert.equal(after.admin.peek.term, before.admin.peek.term);
});
