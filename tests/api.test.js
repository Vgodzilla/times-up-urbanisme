// Tests d'intégration : vrai serveur HTTP, vrais flux SSE, vraie horloge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { silent, tmpDb } from './helpers.js';
import { LIMITS, sleep, boot, client, sse, newGame, act } from './net.js';

test('API : création, code unique, rejoindre, troisième téléphone refusé (HTTP 409)', async () => {
  const { app, base } = await boot();
  try {
    const c = client(base);
    const g = await newGame(c);
    assert.match(g.code, /^[A-HJ-NP-Z2-9]{5}$/);
    const info = await c.get(`/api/games/${g.code}/exists`);
    assert.deepEqual(info.body.teams, { 1: { taken: true }, 2: { taken: true } });
    const third = await c.post(`/api/games/${g.code}/join`, { team: 1 });
    assert.equal(third.status, 409);
    assert.equal(third.body.error.code, 'game_full');
    const again = await c.post(`/api/games/${g.code}/join`, { team: 1, token: g.t1 });   // actualisation de page / reconnexion
    assert.equal(again.status, 200); assert.equal(again.body.reconnected, true); assert.equal(again.body.token, g.t1);
    assert.equal((await c.get(`/api/games/ZZZZZ/exists`)).status, 404);
    assert.equal((await c.get(`/api/games/${g.code}/state`)).status, 401);
    assert.equal((await c.get(`/api/games/${g.code}/state`, { token: 'faux' })).status, 401);
  } finally { await app.close(); }
});

test('API : erreurs gérées proprement (JSON invalide, route inconnue, méthode, corps trop gros)', async () => {
  const { app, base } = await boot();
  try {
    const bad = await fetch(base + '/api/games', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{pas du json' });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, 'bad_json');
    assert.equal((await fetch(base + '/api/nimporte')).status, 404);
    const big = await fetch(base + '/api/games', { method: 'POST', body: 'x'.repeat(50000) });
    assert.equal(big.status, 413);
    const inv = await client(base).post('/api/games', { settings: { turnSeconds: 99999 } });
    assert.equal(inv.status, 400); assert.equal(inv.body.error.code, 'invalid_settings');
    const health = await (await fetch(base + '/api/health')).json();
    assert.equal(health.ok, true);
  } finally { await app.close(); }
});

test('statique : application servie, repli SPA, pas de traversée de répertoire', async () => {
  const { app, base } = await boot();
  try {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200); assert.match(await home.text(), /Time's Up/);
    assert.equal((await fetch(base + '/j/ABCDE')).status, 200);              // route d'application
    assert.equal((await fetch(base + '/js/main.js')).status, 200);
    assert.equal((await fetch(base + '/inconnu.js')).status, 404);
    for (const p of ['/..%2f..%2fconfig.js', '/%2e%2e/%2e%2e/config.js', '/..%2fserver%2fdb.js']) {
      const r = await fetch(base + p); const t = await r.text();
      assert.ok(!t.includes('organizerPassword') && !t.includes('DatabaseSync'), `traversée ${p}`);
    }
    assert.equal((await fetch(base + '/data/timesup.sqlite')).status, 404, 'la base n\'est pas servie');
  } finally { await app.close(); }
});

test('temps réel : pas de fuite de carte vers l\'équipe inactive sur le flux SSE brut', async () => {
  const { app, base } = await boot();
  try {
    const c = client(base); const g = await newGame(c);
    const s1 = sse(base, g.code, g.t1), s2 = sse(base, g.code, g.t2), so = sse(base, g.code, g.org);
    await Promise.all([s1.ready, s2.ready, so.ready]);
    await act(c, g, g.org, 'start_game'); await act(c, g, g.org, 'launch_round');
    await act(c, g, g.t1, 'start_turn');
    const terms = new Set();
    for (let i = 0; i < 10; i++) {
      const v = await s1.until((x) => x.card && !terms.has(x.card.term));
      terms.add(v.card.term);
      const r = await act(c, g, g.t1, i % 4 === 3 ? 'pass' : 'found', { seq: v.card.seq });
      assert.equal(r.status, 200);
    }
    await s2.until((x) => x.scores[1].total >= 7);
    await so.until((x) => x.scores[1].total >= 7);
    assert.ok(terms.size >= 10);
    const raw2 = s2.raw();
    for (const t of terms) assert.ok(!raw2.includes(t), `fuite de « ${t} » vers l'équipe 2`);
    assert.ok(!s2.events.some((e) => e.card), 'aucune carte dans les états de l\'équipe 2');
    assert.ok(!raw2.includes('"peek"') && !raw2.includes('"admin"'), 'aucune donnée d\'administration chez les équipes');
    assert.ok(so.raw().includes('"peek"'), 'l\'organisateur reçoit bien les données d\'administration');
    assert.ok(s1.events.some((e) => e.card), 'l\'équipe active reçoit bien ses cartes');
    // présence : les deux équipes et l'organisateur sont vus connectés
    assert.deepEqual(so.last().teams.map((t) => t.connected), [true, true]);
    [s1, s2, so].forEach((s) => s.close());
  } finally { await app.close(); }
});

test('11 + 12. minuteur serveur réel : le tour s\'arrête seul, les deux téléphones reçoivent la fin, alternance', async () => {
  const { app, base } = await boot();
  try {
    const c = client(base); const g = await newGame(c, { turnSeconds: 1, turnsPerRound: [4, 4, 4] });
    const s1 = sse(base, g.code, g.t1), s2 = sse(base, g.code, g.t2);
    await Promise.all([s1.ready, s2.ready]);
    await act(c, g, g.org, 'start_game'); await act(c, g, g.org, 'launch_round');
    const t0 = Date.now();
    await act(c, g, g.t1, 'start_turn');
    const running = await s2.until((v) => v.phase === 'turn_running');
    assert.ok(running.active.endsAt - running.serverNow <= 1000 && running.active.endsAt > running.serverNow, 'heure de fin calculée côté serveur');
    const seq = (await s1.until((v) => v.card)).card.seq;
    await act(c, g, g.t1, 'found', { seq });
    const ended1 = await s1.until((v) => v.phase === 'turn_ready', 3000);
    const ended2 = await s2.until((v) => v.phase === 'turn_ready', 3000);
    const dt = Date.now() - t0;
    assert.ok(dt >= 900 && dt < 2500, `fin de tour attendue ~1 s, constatée ${dt} ms`);
    assert.equal(ended1.active.team, 2); assert.equal(ended2.active.team, 2);
    assert.equal(ended1.scores[1].total, 1, 'point sauvegardé');
    assert.equal(ended1.lastTurn.reason, 'timeout');
    const late = await act(c, g, g.t1, 'found', { seq: seq + 1 });
    assert.ok([403, 409].includes(late.status), 'action tardive refusée');
    assert.equal((await act(c, g, g.t1, 'start_turn')).status, 403, 'l\'équipe 1 ne peut pas démarrer le tour de l\'équipe 2');
    assert.equal((await act(c, g, g.t2, 'start_turn')).status, 200);
    [s1, s2].forEach((s) => s.close());
  } finally { await app.close(); }
});

test('20. double validation concurrente : 25 requêtes simultanées avec la même carte → un seul point', async () => {
  const { app, base } = await boot();
  try {
    const c = client(base); const g = await newGame(c);
    await act(c, g, g.org, 'start_game'); await act(c, g, g.org, 'launch_round');
    const v = (await act(c, g, g.t1, 'start_turn')).body.view;
    const res = await Promise.all(Array.from({ length: 25 }, (_, i) => act(c, g, g.t1, i % 5 === 0 ? 'pass' : 'found', { seq: v.card.seq })));
    assert.equal(res.filter((r) => r.status === 200).length, 1, 'une seule action acceptée');
    assert.ok(res.filter((r) => r.status === 409).every((r) => r.body.error.code === 'stale_card'));
    const st = (await c.get(`/api/games/${g.code}/state`, { token: g.org })).body.view;
    assert.ok(st.scores[1].total <= 1);
    assert.equal(st.pile.remaining, st.scores[1].total === 1 ? 39 : 40);
  } finally { await app.close(); }
});

test('17-18. actualisation de page et redémarrage du serveur : session, scores et tour en cours restaurés', async () => {
  const b1 = await boot();
  const c1 = client(b1.base); const g = await newGame(c1, { turnSeconds: 60 });
  await act(c1, g, g.org, 'start_game'); await act(c1, g, g.org, 'launch_round');
  let v = (await act(c1, g, g.t1, 'start_turn')).body.view;
  for (let i = 0; i < 3; i++) { v = (await act(c1, g, g.t1, 'found', { seq: v.card.seq })).body.view; }
  const endsAt = v.active.endsAt;
  await b1.app.close();                                           // arrêt brutal du serveur

  const b2 = createApp({ port: 0, host: '127.0.0.1', dbPath: b1.dbPath, logger: silent, game: { limits: LIMITS } });
  const port = await b2.listen(0, '127.0.0.1');
  try {
    const c2 = client(`http://127.0.0.1:${port}`);
    const st1 = (await c2.get(`/api/games/${g.code}/state`, { token: g.t1 })).body.view;
    assert.equal(st1.phase, 'turn_running');
    assert.equal(st1.scores[1].total, 3, 'scores conservés');
    assert.equal(st1.active.endsAt, endsAt);
    assert.equal(typeof st1.card.term, 'string');
    // les téléphones se reconnectent avec leur jeton, sans recréer d'équipe
    const rj = await c2.post(`/api/games/${g.code}/join`, { team: 2, token: g.t2 });
    assert.equal(rj.body.reconnected, true);
    const s2 = sse(`http://127.0.0.1:${port}`, g.code, g.t2); await s2.ready;
    assert.equal((await s2.until((x) => x.phase)).scores[1].total, 3);
    assert.equal((await act(c2, g, g.t1, 'found', { seq: st1.card.seq })).status, 200, 'la partie continue');
    s2.close();
  } finally { await b2.close(); }
});

test('18b. redémarrage après l\'expiration d\'un tour : le tour est clos au retour du serveur', async () => {
  const b1 = await boot();
  const c1 = client(b1.base); const g = await newGame(c1, { turnSeconds: 1 });
  await act(c1, g, g.org, 'start_game'); await act(c1, g, g.org, 'launch_round');
  const v = (await act(c1, g, g.t1, 'start_turn')).body.view;
  await act(c1, g, g.t1, 'found', { seq: v.card.seq });
  await b1.app.close();
  await sleep(1300);
  const b2 = createApp({ port: 0, host: '127.0.0.1', dbPath: b1.dbPath, logger: silent, game: { limits: LIMITS } });
  const port = await b2.listen(0, '127.0.0.1');
  try {
    const st = (await client(`http://127.0.0.1:${port}`).get(`/api/games/${g.code}/state`, { token: g.org })).body.view;
    assert.equal(st.phase, 'turn_ready'); assert.equal(st.active.team, 2); assert.equal(st.scores[1].total, 1);
  } finally { await b2.close(); }
});

test('place libérée par l\'organisateur : le flux de l\'ancien téléphone reçoit « revoked »', async () => {
  const { app, base } = await boot();
  try {
    const c = client(base); const g = await newGame(c);
    const s2 = sse(base, g.code, g.t2); await s2.ready;
    await act(c, g, g.org, 'release_team', { team: 2 });
    await sleep(150);
    assert.ok(s2.events.some((e) => e.__event === 'revoked'));
    assert.equal((await c.get(`/api/games/${g.code}/state`, { token: g.t2 })).status, 401);
    assert.equal((await c.post(`/api/games/${g.code}/join`, { team: 2 })).status, 200);
    s2.close();
  } finally { await app.close(); }
});

test('mot de passe organisateur : exigé à la création, reprise de la main possible', async () => {
  const { app, base } = await boot({ organizerPassword: 'secret-jpe' });
  try {
    const c = client(base);
    assert.equal((await c.post('/api/games', {})).status, 401);
    assert.equal((await c.post('/api/games', { password: 'faux' })).status, 401);
    const ok = await c.post('/api/games', { password: 'secret-jpe' });
    assert.equal(ok.status, 201);
    assert.equal((await c.post(`/api/games/${ok.body.code}/organizer-login`, { password: 'faux' })).status, 401);
    const back = await c.post(`/api/games/${ok.body.code}/organizer-login`, { password: 'secret-jpe' });
    assert.equal(back.body.organizerToken, ok.body.organizerToken);
    assert.equal((await c.get('/api/meta')).body.requiresPassword, true);
  } finally { await app.close(); }
});

test('limitation de débit : les tentatives de devinette de code sont freinées', async () => {
  const { app, base } = await boot({ rateLimit: { join: 5, create: 50, login: 5 } });
  try {
    const c = client(base);
    const codes = [];
    for (let i = 0; i < 8; i++) codes.push((await c.get('/api/games/ABCDE/exists')).status);
    assert.deepEqual(codes.slice(0, 5), [404, 404, 404, 404, 404]);
    assert.ok(codes.slice(5).every((s) => s === 429));
  } finally { await app.close(); }
});
