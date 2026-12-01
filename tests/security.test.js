// Sécurité : écran TV public, jetons, production, sauvegardes, limitation par échecs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp, assertProductionConfig } from '../server/app.js';
import baseConfig from '../config.js';
import { silent, tmpDb, makeService, readyGame, startFirstTurn } from './helpers.js';
import { LIMITS, sleep, boot, client, sse, newGame, act } from './net.js';
import { startBackups, pruneBackups } from '../server/backup.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ------------------------------------------------------------------ écran TV
const TV_KEYS = ['v', 'role', 'serverNow', 'code', 'phase', 'round', 'settings', 'teams', 'active', 'scores', 'pile', 'lastTurn', 'rounds', 'result', 'debrief'];

test('TV : la vue publique ne contient que des clés autorisées, jamais de carte, de jeton ni de donnée d\'administration', () => {
  const env = makeService();
  const g = readyGame(env);
  startFirstTurn(env, g);
  const tv = env.svc.tvView(g.code);
  assert.equal(tv.phase, 'turn_running');
  for (const k of Object.keys(tv)) assert.ok(TV_KEYS.includes(k), `clé non autorisée sur la TV : ${k}`);
  assert.deepEqual(Object.keys(tv.pile).sort(), ['foundInRound', 'total']);   // pas de nombre restant ni de carte
  const raw = JSON.stringify(tv);
  assert.ok(!raw.includes(g.org) && !raw.includes(g.t1) && !raw.includes(g.t2), 'aucun jeton');
  for (const bad of ['"card"', '"peek"', '"admin"', '"definition"', '"example"', 'organizerToken', 'token']) assert.ok(!raw.includes(bad), `la TV contient ${bad}`);
});

test('TV : le terme à deviner n\'apparaît jamais sur la TV pendant un tour, ni entre les tours, sur toute une manche', () => {
  const env = makeService({ seedRng: 3 });
  const g = readyGame(env, { turnSeconds: 20, turnsPerRound: [6, 2, 2] });
  env.svc.act(g.code, g.org, 'start_game'); env.svc.act(g.code, g.org, 'launch_round');
  const allTerms = new Set();
  const heads = [];
  for (let turn = 0; turn < 6; turn++) {
    const team = env.svc.view(g.code, g.org).active.team;
    env.svc.act(g.code, g.tok[team], 'start_turn');
    for (let i = 0; i < 4; i++) {
      const card = env.svc.view(g.code, g.tok[team]).card;
      heads.push(card.term); allTerms.add(card.term);
      const raw = JSON.stringify(env.svc.tvView(g.code));
      assert.ok(!raw.includes(`"${card.term}"`), `fuite TV du terme actif « ${card.term} »`);
      env.svc.act(g.code, g.tok[team], i % 2 ? 'pass' : 'found', { seq: card.seq });
    }
    // entre deux tours : la carte en tête de pioche (non résolue) ne doit pas fuiter non plus
    env.svc.act(g.code, g.org, 'end_turn');
    const head = env.svc.view(g.code, g.org).admin.peek?.term;
    if (head) assert.ok(!JSON.stringify(env.svc.tvView(g.code)).includes(`"${head}"`), `fuite TV de la tête de pioche « ${head} »`);
  }
});

test('TV : pendant un tour la TV ne reçoit pas les termes déjà trouvés (qui peuvent redevenir la carte active à la manche suivante)', () => {
  const env = makeService();
  const g = readyGame(env, { turnsPerRound: [2, 2, 2] });
  startFirstTurn(env, g);
  const c = env.svc.view(g.code, g.t1).card;
  env.svc.act(g.code, g.t1, 'found', { seq: c.seq });
  env.svc.act(g.code, g.org, 'end_turn');
  let tv = env.svc.tvView(g.code);
  assert.equal(tv.phase, 'turn_ready');
  assert.ok(tv.lastTurn.found.some((f) => f.term === c.term), 'récapitulatif du dernier tour visible entre deux tours');
  env.svc.act(g.code, g.t2, 'start_turn');
  tv = env.svc.tvView(g.code);
  assert.equal(tv.lastTurn, null, 'plus de récapitulatif pendant le tour');
  for (const t of [g.t1, g.t2]) assert.equal(env.svc.view(g.code, t).lastTurn, null);
});

test('TV : le débrief n\'est visible sur la TV que lorsque l\'organisateur le dévoile', () => {
  const env = makeService();
  const g = readyGame(env, { turnsPerRound: [1, 1, 1] });
  startFirstTurn(env, g);
  for (const r of [1, 2, 3]) {
    if (r > 1) { env.svc.act(g.code, g.org, 'launch_round'); const t = env.svc.view(g.code, g.org).active.team; env.svc.act(g.code, g.tok[t], 'start_turn'); }
    const t = env.svc.view(g.code, g.org).active.team;
    const c = env.svc.view(g.code, g.tok[t]).card;
    env.svc.act(g.code, g.tok[t], 'found', { seq: c.seq });
    env.svc.act(g.code, g.org, 'end_turn');
    env.svc.act(g.code, g.org, 'next_round');
  }
  let tv = env.svc.tvView(g.code);
  assert.equal(tv.phase, 'finished');
  assert.ok(tv.result && tv.debrief.visible === false && tv.debrief.card === null, 'masqué par défaut');
  assert.ok(!JSON.stringify(tv).includes('"definition"'));
  env.svc.act(g.code, g.org, 'debrief_select', { ids: ['C03', 'C21'] });
  env.svc.act(g.code, g.org, 'debrief_tv', { visible: true });
  tv = env.svc.tvView(g.code);
  assert.equal(tv.debrief.visible, true);
  assert.equal(tv.debrief.card.term, 'ZAN');
  env.svc.act(g.code, g.org, 'debrief_focus', { index: 1 });
  assert.equal(env.svc.tvView(g.code).debrief.card.term, 'SIG');
  env.svc.act(g.code, g.org, 'debrief_tv', { visible: false });
  assert.equal(env.svc.tvView(g.code).debrief.visible, false);
  // une équipe ne peut pas piloter la TV
  assert.throws(() => env.svc.act(g.code, g.t1, 'debrief_tv', { visible: true }), (e) => e.code === 'forbidden');
  assert.throws(() => env.svc.act(g.code, g.org, 'debrief_tv', { visible: 'oui' }), (e) => e.code === 'bad_request');
});

test('TV via HTTP : accès public sans jeton, flux SSE sans fuite de carte, aucune action possible, plafond d\'écrans', async () => {
  const { app, base } = await boot({ maxTvPerGame: 2 });
  try {
    const c = client(base); const g = await newGame(c);
    assert.equal((await c.get(`/api/games/${g.code}/tv/state`)).status, 200);
    assert.equal((await c.get(`/api/games/ZZZZZ/tv/state`)).status, 404);
    const tv1 = sse(base, g.code, null, { tv: true }), tv2 = sse(base, g.code, null, { tv: true }), s1 = sse(base, g.code, g.t1);
    await Promise.all([tv1.ready, tv2.ready, s1.ready]);
    await assert.rejects(sse(base, g.code, null, { tv: true }).ready, /429/, '3e écran refusé');
    await act(c, g, g.org, 'start_game'); await act(c, g, g.org, 'launch_round'); await act(c, g, g.t1, 'start_turn');
    const terms = [];
    for (let i = 0; i < 8; i++) {
      const v = await s1.until((x) => x.card && !terms.includes(x.card.term));
      terms.push(v.card.term);
      await act(c, g, g.t1, i % 3 === 2 ? 'pass' : 'found', { seq: v.card.seq });
    }
    await tv1.until((x) => x.scores[1].total >= 5);
    const raw = tv1.raw();
    for (const t of terms) assert.ok(!raw.includes(t), `fuite de « ${t} » vers la TV`);
    assert.ok(!/"card"|"peek"|"admin"|"token"/.test(raw));
    assert.equal(tv1.last().role, 'tv');
    // présence : l'organisateur voit les écrans TV connectés
    const so = sse(base, g.code, g.org); await so.ready;
    assert.equal((await so.until((x) => x.admin)).admin.tvCount, 2);
    // la TV (ou n'importe qui sans jeton) n'a aucun droit de pilotage
    for (const tok of [null, g.code, 'tv', '']) {
      const r = await act(c, g, tok || undefined, 'next_round');
      assert.equal(r.status, 401);
      assert.equal((await act(c, g, tok || undefined, 'finish')).status, 401);
    }
    assert.equal((await c.get(`/api/games/${g.code}/state`)).status, 401, 'l\'état complet reste protégé');
    [tv1, tv2, s1, so].forEach((s) => s.close());
  } finally { await app.close(); }
});

// ------------------------------------------------------------------ jetons
test('jetons : acceptés uniquement dans l\'en-tête Authorization, jamais dans l\'URL ni dans le corps', async () => {
  const { app, base } = await boot();
  try {
    const c = client(base); const g = await newGame(c);
    assert.equal((await fetch(`${base}/api/games/${g.code}/state?token=${g.org}`)).status, 401);
    assert.equal((await fetch(`${base}/api/games/${g.code}/events?token=${g.org}`)).status, 401);
    const r = await fetch(`${base}/api/games/${g.code}/action`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'start_game', token: g.org }) });
    assert.equal(r.status, 401);
    assert.equal((await c.get(`/api/games/${g.code}/state`, { token: g.org })).status, 200);
  } finally { await app.close(); }
});

test('jetons : un jeton d\'équipe ne donne aucun droit d\'organisateur ; en-têtes de sécurité présents', async () => {
  const { app, base } = await boot();
  try {
    const c = client(base); const g = await newGame(c);
    for (const type of ['start_game', 'pause', 'resume', 'end_turn', 'next_round', 'finish', 'reset', 'release_team', 'configure', 'debrief_select', 'debrief_focus', 'debrief_tv']) {
      const r = await act(c, g, g.t1, type, { team: 2, visible: true, ids: [], index: 0 });
      assert.equal(r.status, 403, `${type} devrait être interdit à une équipe`);
    }
    const res = await fetch(base + '/');
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
  } finally { await app.close(); }
});

// ------------------------------------------------------------------ production
test('production : le serveur refuse de démarrer sans mot de passe organisateur (ou trop court)', () => {
  assert.throws(() => assertProductionConfig({ ...baseConfig, isProduction: true, organizerPassword: '' }), /ORGANIZER_PASSWORD est obligatoire/);
  assert.throws(() => assertProductionConfig({ ...baseConfig, isProduction: true, organizerPassword: 'court' }), /trop court/);
  assert.doesNotThrow(() => assertProductionConfig({ ...baseConfig, isProduction: true, organizerPassword: 'un-vrai-mot-de-passe' }));
  assert.doesNotThrow(() => assertProductionConfig({ ...baseConfig, isProduction: false, organizerPassword: '' }));
  assert.throws(() => createApp({ isProduction: true, organizerPassword: '', dbPath: ':memory:', logger: silent }), /obligatoire/);
});

test('production : processus réel – refus sans mot de passe, démarrage et HSTS avec mot de passe', async () => {
  const run = (env) => { try { execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], { cwd: ROOT, env: { PATH: process.env.PATH, NODE_ENV: 'production', PORT: '0', DB_PATH: tmpDb(), ...env }, timeout: 3000, stdio: 'pipe' }); return { code: 0 }; } catch (e) { return { code: e.status, err: String(e.stderr) + String(e.stdout) }; } };
  const refused = run({});
  assert.equal(refused.code, 1);
  assert.match(refused.err, /ORGANIZER_PASSWORD est obligatoire/);
  const { app, base } = await boot({ isProduction: true, organizerPassword: 'mot-de-passe-jpe' });
  try {
    const r = await fetch(base + '/api/health');
    assert.match(r.headers.get('strict-transport-security'), /max-age/);
    const h = await r.json(); assert.equal(h.db, true);
    assert.equal((await client(base).post('/api/games', {})).status, 401, 'création impossible sans mot de passe');
  } finally { await app.close(); }
});

// ------------------------------------------------------------------ limitation par échecs
test('limitation : les succès ne sont jamais limités (30 élèves derrière la même IP), seuls les échecs le sont', async () => {
  const { app, base } = await boot({ rateLimit: { join: 5, create: 50, login: 3 } });
  try {
    const c = client(base); const g = await newGame(c);
    for (let i = 0; i < 120; i++) assert.equal((await c.get(`/api/games/${g.code}/exists`)).status, 200);
    for (let i = 0; i < 5; i++) assert.equal((await c.get('/api/games/AAAAA/exists')).status, 404);
    assert.equal((await c.get('/api/games/AAAAA/exists')).status, 429);
    assert.equal((await c.get(`/api/games/${g.code}/exists`)).status, 429, 'après trop d\'échecs, même un code valide est freiné');
    assert.equal((await c.get(`/api/games/${g.code}/state`, { token: g.org })).status, 200, 'les sessions authentifiées ne sont pas affectées');
  } finally { await app.close(); }
});

test('limitation : un jeton périmé qui réessaie en boucle ne bloque pas les autres élèves', async () => {
  const { app, base } = await boot({ rateLimit: { join: 5, create: 50, login: 3 } });
  try {
    const c = client(base); const g = await newGame(c);
    for (let i = 0; i < 30; i++) assert.equal((await c.get(`/api/games/${g.code}/state`, { token: 'perime' })).status, 401);
    assert.equal((await c.get(`/api/games/${g.code}/exists`)).status, 200);
  } finally { await app.close(); }
});

test('limitation : mots de passe incorrects freinés, bon mot de passe accepté tant que non bloqué', async () => {
  const { app, base } = await boot({ organizerPassword: 'secret-jpe-2026', rateLimit: { join: 40, create: 50, login: 3 } });
  try {
    const c = client(base);
    for (let i = 0; i < 3; i++) assert.equal((await c.post('/api/games', { password: 'x' + i })).status, 401);
    assert.equal((await c.post('/api/games', { password: 'secret-jpe-2026' })).status, 429);
  } finally { await app.close(); }
});

test('IP : derrière un proxy de confiance, la limitation lit l\'adresse ajoutée par le proxy, pas celle que le client falsifie', async () => {
  const { app, base } = await boot({ trustProxy: true, rateLimit: { join: 2, create: 50, login: 3 } });
  try {
    const hit = (xff) => fetch(`${base}/api/games/AAAAA/exists`, { headers: { 'X-Forwarded-For': xff } }).then((r) => r.status);
    assert.equal(await hit('1.1.1.1, 9.9.9.9'), 404);
    assert.equal(await hit('2.2.2.2, 9.9.9.9'), 404);      // l'entrée de gauche change (falsifiée) mais l'IP réelle reste 9.9.9.9
    assert.equal(await hit('3.3.3.3, 9.9.9.9'), 429);
    assert.equal(await hit('3.3.3.3, 8.8.8.8'), 404);      // un autre client réel n'est pas touché
  } finally { await app.close(); }
});

// ------------------------------------------------------------------ sauvegardes
test('sauvegardes : copie cohérente à chaud, rotation, restauration complète', async () => {
  const dbPath = tmpDb();
  const dir = path.join(path.dirname(dbPath), 'backups');
  const app = createApp({ dbPath, logger: silent, backups: false, game: { limits: LIMITS } });
  const port = await app.listen(0, '127.0.0.1');
  const c = client(`http://127.0.0.1:${port}`);
  const job = startBackups({ store: app.store, dir, everyMinutes: 1, keep: 2, log: silent });
  const g = await newGame(c);
  await act(c, g, g.org, 'start_game'); await act(c, g, g.org, 'launch_round');
  const v = (await act(c, g, g.t1, 'start_turn')).body.view;
  await act(c, g, g.t1, 'found', { seq: v.card.seq });
  const target = tmpDb();
  try {
  job.run(); assert.equal(fs.readdirSync(dir).length, 1);
  job.run(); assert.equal(fs.readdirSync(dir).length, 1, 'rien de nouveau → pas de nouvelle copie');
  for (let i = 0; i < 3; i++) { await act(c, g, g.org, 'pause'); await sleep(1100); job.run(); await act(c, g, g.org, 'resume'); }
  assert.ok(fs.readdirSync(dir).length <= 2, 'rotation : seules les 2 plus récentes sont gardées');
  assert.equal(pruneBackups(dir, 2), 0, 'idempotent');
  assert.equal(pruneBackups(dir, 1), 1);

  // restauration par le script officiel dans une base vierge
  const backupFile = path.join(dir, fs.readdirSync(dir).sort().at(-1));
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/restore.js', backupFile], { cwd: ROOT, env: { PATH: process.env.PATH, DB_PATH: target }, encoding: 'utf8' });
  assert.match(out, /restaurée/);
  } finally { job.stop(); await app.close(); }
  const app2 = createApp({ dbPath: target, logger: silent, backups: false, game: { limits: LIMITS } });
  try {
    const st = app2.service.view(g.code, g.org);
    assert.equal(st.scores[1].total, 1, 'les scores sont restaurés');
    assert.equal(app2.service.view(g.code, g.t1).me.team, 1, 'les jetons des équipes sont restaurés');
  } finally { await app2.close(); }
  // une sauvegarde corrompue est refusée
  const bad = path.join(path.dirname(target), 'mauvaise.sqlite'); fs.writeFileSync(bad, 'pas une base');
  assert.throws(() => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/restore.js', bad], { cwd: ROOT, env: { PATH: process.env.PATH, DB_PATH: target }, stdio: 'pipe' }));
});

test('sauvegarde téléchargeable : protégée par le mot de passe, absente sans mot de passe', async () => {
  const noPw = await boot();
  try { assert.equal((await fetch(noPw.base + '/api/backup')).status, 404); } finally { await noPw.app.close(); }
  const { app, base } = await boot({ organizerPassword: 'secret-jpe-2026' });
  try {
    const c = client(base); await newGame(c).catch(() => {});
    assert.equal((await fetch(base + '/api/backup')).status, 401);
    assert.equal((await fetch(base + '/api/backup', { headers: { Authorization: 'Bearer faux' } })).status, 401);
    const r = await fetch(base + '/api/backup', { headers: { Authorization: 'Bearer secret-jpe-2026' } });
    assert.equal(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3', 'fichier SQLite valide');
  } finally { await app.close(); }
});
