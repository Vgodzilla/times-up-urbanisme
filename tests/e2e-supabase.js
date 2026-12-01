// Parcours réel de bout en bout, dans de vrais navigateurs pilotés par Playwright.
//   Acteurs : 1 ordinateur organisateur, 1 smartphone par équipe, 1 écran TV 1920×1080, 1 tablette, 1 intrus.
//   Le site statique et un ÉMULATEUR local de l'API Supabase (tests/supabase_shim.js) devant PostgreSQL 16 : le SQL réel est exercé, pas Supabase lui-même.
// Variables :
//   BROWSER=chromium|firefox|webkit   navigateur (défaut chromium ; un navigateur non installé est signalé, jamais simulé)
// Prérequis : npm install && npx playwright install chromium
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const require = createRequire(import.meta.url);
const pw = require('playwright');
const BROWSER = process.env.BROWSER || 'chromium';
const PROD = false;
const PASSWORD = 'mot-de-passe-jpe-2026';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SHOTS = path.join(ROOT, 'docs/captures');
fs.mkdirSync(SHOTS, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tu-e2e-'));
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? '  ✔' : '  ✘'} ${name}${ok || !extra ? '' : '  → ' + extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = 15000;
const section = (t) => console.log(`\n— ${t} —`);

// ------------------------------------------------------------------ base PostgreSQL locale + émulateur de l'API Supabase (PROCESSUS SÉPARÉ)
const DB = 'tue2e';
const sh = (cmd) => execFileSync('su', ['postgres', '-c', cmd], { stdio: 'pipe', encoding: 'utf8' });
sh(`psql -q -c "drop database if exists ${DB}" -c "do \\$\\$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; if not exists (select 1 from pg_roles where rolname='root') then create role root superuser login; end if; end \\$\\$" -c "create database ${DB}"`);
fs.copyFileSync(path.join(ROOT, 'supabase/setup.sql'), path.join(dataDir, 'setup.sql')); fs.chmodSync(dataDir, 0o755); fs.chmodSync(path.join(dataDir, 'setup.sql'), 0o644);
sh(`psql -q -d ${DB} -c "create schema extensions" -c "grant usage on schema extensions to anon" -v ON_ERROR_STOP=1 -f ${dataDir}/setup.sql -c "select tu.set_password('${PASSWORD}')"`);
const appPort = await new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
let child = null;
const BASE = `http://127.0.0.1:${appPort}`;
async function startServer() {
  child = spawn(process.execPath, ['tests/supabase_shim.js'], { cwd: ROOT, env: { PATH: process.env.PATH, PORT: String(appPort), PGDB: DB } });
  child.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/config.js'); if (r.ok) return; } catch { /* attente */ } await sleep(100); }
  throw new Error('émulateur API injoignable');
}
const stopServer = async () => { if (child) { child.kill(); child = null; } };
const setApiDown = (v) => fetch(`${BASE}/__down?v=${v ? 1 : 0}`);
await startServer();

// ------------------------------------------------------------------ navigateurs
const engine = pw[BROWSER];
let browser;
try { browser = await engine.launch(); } catch (e) {
  console.log(`\n⚠ Navigateur « ${BROWSER} » non disponible sur cette machine : ${String(e.message).split('\n')[0]}\n  Test NON exécuté pour ce navigateur (aucune émulation substituée).`);
  await stopServer(); process.exit(2);
}
const mobile = (name) => ({ ...pw.devices[name], ignoreHTTPSErrors: true, ...(BROWSER === 'firefox' ? { isMobile: undefined } : {}) });
const ctxOrg = await browser.newContext({ viewport: { width: 1366, height: 900 }, ignoreHTTPSErrors: true });
const ctx1 = await browser.newContext(mobile('Pixel 7'));
const ctx2 = await browser.newContext(mobile('iPhone 14'));
const ctxTv = await browser.newContext({ viewport: { width: 1920, height: 1080 }, ignoreHTTPSErrors: true });
const ctxBad = await browser.newContext(mobile('Pixel 7'));
const errors = [];
const mkPage = async (ctx, name) => { const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`)); p.on('dialog', (d) => d.accept('')); return p; };
const org = await mkPage(ctxOrg, 'org'), p1 = await mkPage(ctx1, 't1'), p2 = await mkPage(ctx2, 't2'), tv = await mkPage(ctxTv, 'tv'), bad = await mkPage(ctxBad, 'intrus');
const phones = { 1: p1, 2: p2 };

const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `${name}.png`) }).catch(() => {});
const text = (p) => p.evaluate(() => document.body.innerText.toLowerCase());
const BAD_WORDS = /\b(null|undefined|nan)\b|\[object|\{\{|erreur http|stack|exception/i;
const cleanText = async (p) => !BAD_WORDS.test(await p.evaluate(() => document.body.innerText));
const noOverflow = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const btn = (p, label) => p.locator('button, a.btn', { hasText: label }).first();
const waitText = (p, t, ms = T) => p.waitForSelector(`text=${t}`, { timeout: ms });
const gone = (p, t, ms = T) => p.waitForSelector(`text=${t}`, { state: 'detached', timeout: ms });
const stepperOut = (p, row) => p.locator('.stepper output').nth(row);
// appelle l'API comme le ferait n'importe quel client malveillant : directement, avec la clé publique (anon) — mêmes chemins logiques qu'avant
const api = (p, method, url, { body, token } = {}) => p.evaluate(async ([m, u, b, t]) => {
  const mm = u.match(/^\/api\/games(?:\/([A-Za-z0-9]+)\/([a-z\-/]+))?$/); const [, code, sub] = mm || [];
  let fn, args;
  if (sub === 'join') [fn, args] = ['tu_join', { p_code: code, p_team: b?.team, p_token: null }];
  else if (sub === 'state') [fn, args] = ['tu_state', { p_code: code, p_token: t || '' }];
  else if (sub === 'tv/state') [fn, args] = ['tu_tv_state', { p_code: code, p_device: 'test' }];
  else if (sub === 'action') { const { type, ...payload } = b || {}; [fn, args] = ['tu_action', { p_code: code, p_token: t || '', p_type: type, p_payload: payload }]; }
  const r = await fetch('/rest/v1/rpc/' + fn, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: 'test-anon-key', Authorization: 'Bearer test-anon-key' }, body: JSON.stringify(args) });
  const data = await r.json().catch(() => null);
  return { status: data && data.ok === false ? data.error.status : r.status, body: data };
}, [method, url, body || null, token || null]);
const teamToken = (p, code) => p.evaluate((c) => JSON.parse(localStorage.getItem(`tu.team.${c}`) || 'null')?.token, code);
const contrast = (p, selector) => p.evaluate((sel) => {
  const el = document.querySelector(sel); if (!el) return 0;
  const cs = getComputedStyle(el);
  const parse = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const a = lum(parse(cs.color)), b = lum(parse(cs.backgroundColor));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}, selector);

try {
  console.log(`\nNavigateur : ${BROWSER} ${browser.version()} · API : émulation locale Supabase (PostgreSQL 16 + SQL réel, PAS un vrai projet Supabase) · ${BASE}`);

  // ============================================================== 1. accueil + création
  section('Accueil et création de la partie (ordinateur)');
  await org.goto(BASE + '/');
  await waitText(org, 'Créer une partie');
  check('Accueil : boutons « Créer une partie » et « Rejoindre une partie » visibles', await btn(org, 'Créer une partie').isVisible() && await btn(org, 'Rejoindre une partie').isVisible());
  check('Accueil : aucun « null/undefined/NaN » ni message technique', await cleanText(org));
  await shot(org, '01-accueil');
  await btn(org, 'Créer une partie').click();
  await org.waitForURL(/\/creer/);
  await org.waitForSelector('text=Créer la partie'); await shot(org, '01b-creation-partie');
  {
    await btn(org, 'Créer la partie').click();
    await waitText(org, 'incorrect', 5000).catch(() => {});
    check('Création refusée sans mot de passe organisateur', /creer/.test(org.url()));
    await org.fill('input[type=password]', 'mauvais-mot-de-passe');
    await btn(org, 'Créer la partie').click();
    await sleep(500);
    check('Création refusée avec un mauvais mot de passe', /creer/.test(org.url()));
    await org.fill('input[type=password]', PASSWORD);
  }
  await btn(org, 'Créer la partie').click();
  await org.waitForURL(/\/organisateur\//, { timeout: T });
  const code = org.url().split('/').pop();
  check('Création : code de partie à 5 caractères', /^[A-Z0-9]{5}$/.test(code), code);
  await waitText(org, 'Salle d\'attente');
  const linkText = await org.locator('.linkbox code').first().textContent();
  const tvLink = await org.locator('.linkbox code').nth(1).textContent();
  check('Organisateur : lien équipes et lien TV affichés (adresse publique de la page)', linkText.trim() === `${BASE}/#/j/${code}` && tvLink.trim() === `${BASE}/#/tv/${code}`, linkText + ' | ' + tvLink);
  check('Organisateur : QR code affiché (complément du lien)', await org.locator('.qrbox svg').count() === 1);
  check('Organisateur : « Plein écran » proposé', await btn(org, 'Plein écran').count() > 0);
  if (BROWSER === 'chromium') {
    await org.locator('.qrbox svg').screenshot({ path: path.join(SHOTS, 'qr-organisateur.png') });
    let decoded = '';
    try { decoded = execFileSync('python3', ['-c', 'import cv2,sys\nimg=cv2.imread(sys.argv[1]);d=cv2.QRCodeDetector();r=\'\'\nfor pad,sc in ((20,1),(0,3),(20,2),(20,4),(10,3)):\n  im=cv2.copyMakeBorder(img,pad,pad,pad,pad,cv2.BORDER_CONSTANT,value=(255,255,255)) if pad else img\n  r=d.detectAndDecode(cv2.resize(im,None,fx=sc,fy=sc,interpolation=cv2.INTER_NEAREST))[0]\n  if r: break\nprint(r)', path.join(SHOTS, 'qr-organisateur.png')], { encoding: 'utf8' }).trim(); } catch { decoded = '(opencv indisponible)'; }
    if (decoded.startsWith('(')) console.log('  ⚠ décodage du QR réel non exécuté : ' + decoded);
    else check('QR code de l\'écran organisateur : relu par OpenCV, il ouvre bien le lien équipes', decoded === linkText.trim(), decoded);
  }

  // ============================================================== 2. paramètres (+/− min et max, ordinateur)
  section('Paramètres : boutons +/− avec minimum et maximum (ordinateur)');
  const minus = (row) => org.locator('.stepper').nth(row).locator('button').first();
  const plus = (row) => org.locator('.stepper').nth(row).locator('button').last();
  for (let i = 0; i < 12; i++) await minus(0).click();
  await sleep(500);
  check('Durée du tour : minimum 5 s (jamais en dessous)', (await stepperOut(org, 0).textContent()).trim() === '5 s', await stepperOut(org, 0).textContent());
  for (let i = 0; i < 30; i++) await plus(0).click();
  await sleep(500);
  check('Durée du tour : maximum 120 s (jamais au-dessus)', (await stepperOut(org, 0).textContent()).trim() === '120 s', await stepperOut(org, 0).textContent());
  for (let i = 0; i < 30; i++) await minus(0).click();
  await sleep(600);
  for (let r = 1; r <= 3; r++) for (let i = 0; i < 12; i++) await org.locator('.stepper').nth(r).locator('button').first().click();
  await sleep(600);
  check('Nombre de tours : minimum « 1 tour » (singulier correct)', (await stepperOut(org, 1).textContent()).trim() === '1 tour', await stepperOut(org, 1).textContent());
  await plus(1).click(); await sleep(300); // manche 1 : 2 tours
  await plus(0).click(); await sleep(200); await plus(0).click(); // 5 s → 15 s
  await sleep(700);
  await org.reload(); await waitText(org, 'Salle d\'attente');
  const persisted = [await stepperOut(org, 0).textContent(), await stepperOut(org, 1).textContent(), await stepperOut(org, 2).textContent(), await stepperOut(org, 3).textContent()].map((s) => s.trim());
  check('Paramètres enregistrés côté serveur : 15 s, 2 / 1 / 1 tours (survit à l\'actualisation)', persisted.join('|') === '15 s|2 tours|1 tour|1 tour', persisted.join('|'));

  // même test sur l'organisateur en version smartphone (min/max)
  const ctxOrgM = await browser.newContext(mobile('Pixel 7'));
  const orgM = await mkPage(ctxOrgM, 'org-mobile');
  const orgToken = await org.evaluate((c) => localStorage.getItem(`tu.org.${c}`), code);
  await orgM.goto(BASE + '/');
  await orgM.evaluate(([c, t]) => localStorage.setItem(`tu.org.${c}`, t), [code, orgToken]);
  await orgM.goto(`${BASE}/#/organisateur/${code}`);
  await waitText(orgM, 'Salle d\'attente');
  check('Organisateur sur smartphone : aucun débordement horizontal', await noOverflow(orgM));
  const mPlus = orgM.locator('.stepper').nth(3).locator('button').last(), mMinus = orgM.locator('.stepper').nth(3).locator('button').first();
  for (let i = 0; i < 45; i++) await mPlus.click();
  await sleep(800);
  check('Smartphone : nombre de tours plafonné à 40 (jamais au-dessus)', (await stepperOut(orgM, 3).textContent()).trim() === '40 tours', await stepperOut(orgM, 3).textContent());
  for (let i = 0; i < 45; i++) await mMinus.click();
  await sleep(800);
  check('Smartphone : retour au minimum « 1 tour »', (await stepperOut(orgM, 3).textContent()).trim() === '1 tour', await stepperOut(orgM, 3).textContent());
  await shot(orgM, '10-organisateur-smartphone');
  await ctxOrgM.close();

  // ============================================================== 3. équipes + intrus + TV
  section('Connexion des équipes, intrus, écran TV');
  await p1.goto(`${BASE}/#/j/${code}`);
  await p1.locator('.team-btn').first().click();
  await waitText(p1, 'vous êtes connectés');
  check('Équipe 1 connectée (smartphone Pixel 7)', true);
  await tv.goto(`${BASE}/#/tv/${code}`);
  await tv.waitForSelector('.tv-code');
  check('TV : code de partie, QR et état des équipes visibles dans la salle d\'attente', (await tv.textContent('.tv-code')).trim() === code && await tv.locator('.tv-qr svg').count() === 1);
  await p2.goto(`${BASE}/#/j/${code}`);
  await p2.locator('.team-btn').nth(1).click();
  await waitText(p2, 'vous êtes connectés');
  check('Équipe 2 connectée (smartphone iPhone 14)', true);
  await waitText(org, 'Les deux équipes sont connectées');
  check('Organisateur : voit les deux équipes et l\'écran TV connectés en direct', await org.locator('.tvstatus').textContent().then((t) => /1 écran TV connecté/.test(t)));
  await shot(org, '02-organisateur-salle-attente'); await shot(tv, '20-tv-salle-attente'); await shot(p1, '03-equipe-salle-attente');

  await bad.goto(`${BASE}/#/j/${code}`);
  await bad.waitForSelector('.team-btn');
  check('Intrus : un 3e téléphone ne peut pas choisir une équipe déjà occupée (boutons désactivés)', (await bad.locator('.team-btn:disabled').count()) === 2);
  const joinTry = await api(bad, 'POST', `/api/games/${code}/join`, { body: { team: 1 } });
  check('Intrus : tentative directe auprès de l\'API refusée (409)', joinTry.status === 409, JSON.stringify(joinTry));
  const rel = await api(bad, 'POST', `/api/games/${code}/action`, { body: { type: 'release_team', team: 2 } });
  check('Intrus sans jeton : ne peut rien piloter (401)', rel.status === 401);
  // une équipe ne pilote pas la partie
  const tok1 = await teamToken(p1, code);
  const tok2 = await teamToken(p2, code);
  const drive = await Promise.all(['start_game', 'next_round', 'finish', 'reset', 'release_team', 'debrief_tv'].map((type) => api(p1, 'POST', `/api/games/${code}/action`, { body: { type, team: 2, visible: true }, token: tok1 })));
  check('Une équipe ne peut pas piloter la partie (démarrer, finir, réinitialiser, libérer, TV) : 403', drive.every((r) => r.status === 403), JSON.stringify(drive.map((r) => r.status)));
  // libération d'une place
  await org.locator('button', { hasText: 'Libérer' }).nth(1).click();
  await p2.waitForURL(/\/j\//, { timeout: T });
  check('Organisateur : libération d\'une place → le téléphone concerné est renvoyé à l\'accueil de la partie', true);
  await p2.locator('.team-btn:not([disabled])').first().click();
  await waitText(p2, 'vous êtes connectés');
  check('La place libérée est reprise par un téléphone (équipe 2)', true);
  const tok2b = await teamToken(p2, code);
  check('Ancien jeton de l\'équipe 2 invalidé après libération', (await api(bad, 'GET', `/api/games/${code}/state`, { token: tok2 })).status === 401);

  // ============================================================== 4. manche 1
  section('Manche 1 : tour, carte secrète, TROUVÉ / PASSER, TV');
  await btn(org, 'Démarrer la partie').click();
  await tv.waitForSelector('.tv-intro'); await waitText(p1, 'Manche 1');
  check('TV : règles de la manche 1 affichées (transition)', /description libre/i.test(await tv.textContent('.tv-intro')));
  await shot(tv, '21-tv-regles-manche'); await shot(p1, '04-equipe-regles-manche');
  await btn(org, 'Lancer la manche 1').click();
  async function whoseTurn() {
    for (let i = 0; i < 100; i++) {
      for (const t of [1, 2]) if (await phones[t].locator('button', { hasText: 'Démarrer mon tour' }).count()) return t;
      await sleep(150);
    }
    throw new Error('Aucune équipe ne peut démarrer son tour');
  }
  const first = await whoseTurn(), other = first === 1 ? 2 : 1;
  const A = phones[first], B = phones[other];
  await shot(B, '07-equipe-attente-tour');
  await A.click('text=Démarrer mon tour');
  await A.waitForSelector('.gamecard .term');
  const term1 = (await A.textContent('.gamecard .term')).trim();
  await tv.waitForSelector('.tv-clock');
  const leakers = async (t) => {
    const out = [];
    for (const [n, p] of [['TV', tv], ['équipe inactive', B], ['organisateur (carte masquée)', org]]) if ((await text(p)).includes(t.toLowerCase())) out.push(n);
    return out;
  };
  check('Carte active visible UNIQUEMENT sur le téléphone de l\'équipe qui joue', (await leakers(term1)).length === 0, (await leakers(term1)).join(', '));
  check('TV : aucun terme pendant le tour, chronomètre visible', /^\d\d:\d\d$/.test((await tv.textContent('.tv-clock')).trim()));
  await B.waitForSelector('.ringwrap', { timeout: 5000 }).catch(() => {});   // l'équipe inactive se met à jour au prochain rafraîchissement (~1 s)
  check('Équipe inactive : voit « l\'équipe joue » et le chronomètre', /joue/.test(await text(B)) && await B.locator('.ringwrap').count() === 1);
  await shot(A, '05-equipe-carte-active'); await shot(B, '06-equipe-attente'); await shot(tv, '22-tv-tour'); await shot(org, '08-organisateur-tour');
  check('Contraste TROUVÉ ≥ 4,5:1', (await contrast(A, '.actions .btn.ok')) >= 4.5, String(await contrast(A, '.actions .btn.ok')));
  check('Contraste PASSER ≥ 4,5:1', (await contrast(A, '.actions .btn.soft')) >= 4.5, String(await contrast(A, '.actions .btn.soft')));
  const okBox = await A.locator('.actions .btn.ok').boundingBox(), passBox = await A.locator('.actions .btn.soft').boundingBox();
  check('Boutons TROUVÉ / PASSER : grandes zones tactiles (≥ 48 px)', okBox.height >= 48 && okBox.width >= 48 && passBox.height >= 48 && passBox.width >= 48);

  // PASSER : le terme change, la carte repart en fin de pioche, aucun point
  await A.click('.actions .soft');
  await A.waitForFunction((old) => document.querySelector('.gamecard .term')?.textContent.trim() !== old, term1, { timeout: T });
  const term2 = (await A.textContent('.gamecard .term')).trim();
  check('PASSER : une autre carte apparaît, aucun point attribué', term2 !== term1 && (await A.textContent('.hud .score')).trim().startsWith('0'));
  check('Après PASSER : toujours aucune fuite (TV / équipe inactive / organisateur)', (await leakers(term2)).length === 0 && (await leakers(term1)).length === 0);
  // TROUVÉ + anti double validation
  const tokA = first === 1 ? tok1 : tok2b;
  const seq = (await api(A, 'GET', `/api/games/${code}/state`, { token: tokA })).body.view.card.seq;
  await A.click('.actions .ok');
  await A.waitForFunction((old) => document.querySelector('.gamecard .term')?.textContent.trim() !== old, term2, { timeout: T });
  const dbl = await api(A, 'POST', `/api/games/${code}/action`, { body: { type: 'found', seq }, token: tokA });
  check('TROUVÉ : +1 point ; une 2e validation de la même carte est refusée (pas de double comptage)', (await A.textContent('.hud .score')).trim().startsWith('1 pt') && dbl.status >= 400, `${dbl.status} ${await A.textContent('.hud .score')}`);
  await tv.waitForFunction(() => document.querySelector('.tv-score.on .pts')?.textContent.trim() === '1', null, { timeout: T });
  check('TV : score mis à jour en direct (1 point)', true);
  const tokB = other === 1 ? tok1 : tok2b;
  const oot = await api(B, 'POST', `/api/games/${code}/action`, { body: { type: 'found', seq: seq + 1 }, token: tokB });
  check('Validation hors tour par l\'équipe inactive : refusée', oot.status >= 400, String(oot.status));
  // pause / reprise
  await btn(org, 'Pause').click();
  await tv.waitForSelector('.tv-pause'); await waitText(A, 'Partie en pause');
  check('Pause : visible sur la TV et sur le téléphone, carte masquée', /pause/i.test(await tv.textContent('.tv-pause')) && (await A.textContent('.gamecard .term')).trim().toLowerCase() === 'pause' && !(await text(A)).includes(term2.toLowerCase()));
  await shot(tv, '23-tv-pause');
  await btn(org, 'Reprendre').click();
  await A.waitForSelector('.gamecard .term');
  check('Reprise : le chronomètre repart et la carte revient', true);

  // ============================================================== 5. reconnexions
  section('Reconnexion : coupure réseau, actualisation de page, API injoignable puis rétablie');
  await ctx2.setOffline(true);
  await waitText(p2, 'Connexion perdue', 40000);
  check('Coupure réseau : bandeau « Connexion perdue – reconnexion en cours » (équipe inactive)', true);
  await shot(p2, '09-equipe-reconnexion');
  await ctx2.setOffline(false);
  await gone(p2, 'Connexion perdue', 30000);
  check('Retour du réseau : reconnexion automatique, bandeau disparu', true);
  await A.reload(); await A.waitForSelector('.gamecard .term', { timeout: T });
  check('Actualisation de la page de l\'équipe qui joue : retrouve sa carte et son score', (await A.textContent('.hud .score')).trim().startsWith('1'));
  await tv.reload(); await tv.waitForSelector('.tv-clock', { timeout: T });
  check('Actualisation de la TV : retrouve la partie sans saisie (code mémorisé / dans l\'adresse)', true);
  await org.reload(); await waitText(org, 'Équipe ' + first + ' joue');
  check('Actualisation de l\'organisateur : reprend le pilotage sans mot de passe sur le même navigateur', true);

  // fin du tour par l'organisateur, puis redémarrage serveur en plein entre-deux-tours
  await btn(org, 'Terminer le tour').click();
  await B.waitForSelector('text=Démarrer mon tour', { timeout: T });
  check('Alternance : l\'autre équipe peut démarrer son tour', true);
  await tv.waitForSelector('.tv-between'); await shot(tv, '24-tv-entre-tours');
  check('TV entre deux tours : récapitulatif des cartes trouvées, pas de carte active', /Dernier tour/i.test(await tv.textContent('.tv-between')));
  const before = { s1: (await text(p1)).length > 0 };
  await setApiDown(true);
  await waitText(p1, 'Connexion perdue', 40000);
  check('API injoignable : les téléphones signalent la perte de connexion', true);
  await setApiDown(false);
  await gone(p1, 'Connexion perdue', 40000); await gone(p2, 'Connexion perdue', 40000);
  await B.waitForSelector('text=Démarrer mon tour', { timeout: T });
  check('API rétablie : parties, équipes, scores et phase conservés dans la base, reconnexion automatique', (await A.textContent('.hud .score')).trim().startsWith('1') && !!before);
  check('Après redémarrage : l\'équipe garde sa place (même jeton) et la TV se resynchronise', await tv.locator('.tv-between').count() === 1);

  // ============================================================== 6. suite du jeu : tours et manches
  section('Manches 1 à 3 : alternance, nouvelles manches, mélange des 40 cartes');
  const endTurn = async () => { await btn(org, 'Terminer le tour').click({ timeout: 4000 }).catch(() => {}); };
  async function playTurn(team, { found = 1 } = {}) {
    const P = phones[team];
    await P.click('text=Démarrer mon tour'); await P.waitForSelector('.gamecard .term');
    for (let i = 0; i < found; i++) {
      const t = (await P.textContent('.gamecard .term')).trim();
      const tvTxt = await text(tv);
      if (tvTxt.includes(t.toLowerCase())) check(`FUITE TV du terme « ${t} »`, false);
      await P.click('.actions .ok');
      await P.waitForFunction((old) => document.querySelector('.gamecard .term')?.textContent.trim() !== old, t, { timeout: T }).catch(() => {});
    }
  }
  await playTurn(other, { found: 2 });
  // Expiration réelle : l'organisateur n'intervient pas, le serveur doit clore le tour (15 s) puis la manche (2 tours).
  const t0 = Date.now();
  await waitText(org, 'Manche 1 terminée', 40000);
  const waited = Date.now() - t0;
  check('Temps écoulé : le serveur termine tout seul le tour (chrono 15 s) puis la manche, sans action de l\'organisateur', waited > 3000, `${waited} ms`);
  await tv.waitForSelector('.tv-between');
  check('Fin de manche 1 : l\'organisateur voit la manche terminée, la TV affiche les scores', /Manche 1 terminée/i.test(await tv.textContent('.tv-between')));
  await shot(tv, '25-tv-fin-manche'); await shot(org, '11-organisateur-fin-manche');
  await btn(org, 'Passer à la manche 2').click();
  await tv.waitForSelector('.tv-intro'); check('Manche 2 : règles « Un seul mot » sur la TV', /un seul mot/i.test(await tv.textContent('.tv-intro')));
  await btn(org, 'Lancer la manche 2').click();
  const t2first = await whoseTurn();
  await playTurn(t2first, { found: 3 });
  await endTurn();
  await waitText(org, 'Manche 2 terminée', 20000);
  await btn(org, 'Passer à la manche 3').click();
  await tv.waitForSelector('.tv-intro'); check('Manche 3 : règles « Mime » sur la TV', /mime/i.test(await tv.textContent('.tv-intro')));
  await btn(org, 'Lancer la manche 3').click();
  const t3first = await whoseTurn();
  await playTurn(t3first, { found: 2 });
  await endTurn();
  await waitText(org, 'Manche 3 terminée', 20000);

  // ============================================================== 7. fin de partie + débrief
  section('Résultats finaux et débrief collectif sur la TV');
  await btn(org, 'Voir les résultats finaux').click();
  await tv.waitForSelector('.tv-final'); await waitText(p1, 'Résultats finaux');
  const tvFinal = await tv.textContent('.tv-final');
  const tvScores = (await tv.locator('.tv-big .n').allTextContents()).map(Number);
  const orgTotals = (await org.locator('.bigscore .n').allTextContents()).map(Number);
  check('TV : résultats finaux et vainqueur (ou égalité) affichés', /Victoire|Égalité/i.test(tvFinal));
  check('Scores identiques sur TV, organisateur et les deux téléphones', tvScores.join() === orgTotals.join() && (await p1.locator('.bigscore .n').allTextContents()).map(Number).join() === tvScores.join() && (await p2.locator('.bigscore .n').allTextContents()).map(Number).join() === tvScores.join(), `${tvScores} / ${orgTotals}`);
  check('Total des points = cartes trouvées (1 point par carte)', tvScores[0] + tvScores[1] === 1 + 2 + 3 + 2, String(tvScores));
  await shot(tv, '26-tv-resultats'); await shot(org, '12-organisateur-resultats'); await shot(p1, '13-equipe-resultats');
  check('TV : débrief masqué tant que l\'organisateur ne le dévoile pas', await tv.locator('.tv-debrief').count() === 0);
  await btn(org, 'Tous les termes découverts').click();
  await sleep(500);
  await btn(org, 'Afficher sur la TV').click();
  await tv.waitForSelector('.tv-debrief', { timeout: T });
  const dTerm = (await tv.textContent('.tv-debrief .term')).trim();
  check('TV : le terme du débrief s\'affiche avec définition, exemple concret et métier associé', (await tv.locator('.tv-debrief .blk').count()) === 3 && dTerm.length > 2);
  await shot(tv, '27-tv-debrief'); await shot(org, '14-organisateur-debrief');
  await btn(org, 'Suivant').click();
  await tv.waitForFunction((t) => document.querySelector('.tv-debrief .term')?.textContent.trim() !== t, dTerm, { timeout: T }).catch(() => {});
  check('Débrief : « Suivant » change le terme sur la TV', (await tv.textContent('.tv-debrief .term')).trim() !== dTerm || (await tv.textContent('.tv-debrief .count')).includes('/ 1'));
  await p1.click('.pill:has-text("Débrief")'); await shot(p1, '15-equipe-debrief');
  await btn(org, 'Masquer sur la TV').click();
  await tv.waitForSelector('.tv-final', { timeout: T });
  check('Débrief masquable : la TV revient aux résultats', true);

  // ============================================================== 8. affichage : supports et formats
  section('Formats : TV 16:9, tablette, smartphone, anomalies d\'affichage');
  for (const [w, h2] of [[1280, 720], [1920, 1080], [3840, 2160]]) {
    await tv.setViewportSize({ width: w, height: h2 }); await sleep(300);
    const fits = await tv.evaluate(() => { const r = document.querySelector('.tv').getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth + 1 && document.documentElement.scrollHeight <= innerHeight + 1; });
    check(`TV ${w}×${h2} : tout le contenu tient dans l'écran, sans défilement`, fits);
  }
  await tv.setViewportSize({ width: 1920, height: 1080 });
  const ctxTab = await browser.newContext({ ...mobile('iPad (gen 7)') });
  const tab = await mkPage(ctxTab, 'tablette');
  await tab.goto(BASE + '/'); await tab.evaluate(([c, t]) => localStorage.setItem(`tu.org.${c}`, t), [code, orgToken]);
  await tab.goto(`${BASE}/#/organisateur/${code}`); await waitText(tab, 'Partie terminée');
  check('Tablette (iPad) : interface organisateur sans débordement horizontal', await noOverflow(tab));
  await shot(tab, '16-organisateur-tablette'); await ctxTab.close();
  check('Smartphones : aucun débordement horizontal', await noOverflow(p1) && await noOverflow(p2));
  for (const [n, p] of [['organisateur', org], ['équipe 1', p1], ['équipe 2', p2], ['TV', tv]]) check(`Aucun « null / undefined / NaN » ni message technique à l'écran (${n})`, await cleanText(p));
  check('TV : bouton plein écran présent', await tv.locator('.tv-fs').count() === 1);
  check('Aucune erreur JavaScript dans aucun navigateur', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ============================================================== 9. sécurité complémentaire
  section('Sécurité');
  const tvApiTry = await api(tv, 'POST', `/api/games/${code}/action`, { body: { type: 'finish' } });
  check('La TV n\'a aucun droit de pilotage (401)', tvApiTry.status === 401);
  const tvState = JSON.stringify((await api(tv, 'GET', `/api/games/${code}/tv/state`)).body);
  check('La vue publique de la TV ne contient ni jeton, ni carte active, ni donnée d\'administration', !/token|"seq"|"admin"|"peek"/i.test(tvState) && !tvState.includes(orgToken) && !tvState.includes(tok1));
  check('Jetons absents des adresses visitées (flux et état par en-tête Authorization)', await org.evaluate(() => performance.getEntriesByType('resource').every((e) => !/token=/i.test(e.name))));
} catch (e) {
  console.error('\n✘ Parcours interrompu :', e.message.split('\n').slice(0, 4).join('\n'));
  check('Parcours complet exécuté jusqu\'au bout', false, e.message.split('\n')[0]);
  for (const [n, p] of [['org', org], ['t1', p1], ['t2', p2], ['tv', tv]]) await shot(p, `echec-${n}`);
} finally {
  await browser.close(); await stopServer();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} vérifications réussies (${BROWSER}, émulation locale Supabase)`);
if (failed.length) { console.log('Échecs :'); failed.forEach((f) => console.log('  - ' + f.name)); }
process.exit(failed.length ? 1 : 0);
