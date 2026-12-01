// Serveur HTTP sans dépendance : API JSON, flux SSE et fichiers statiques.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { GameError } from './game/service.js';
import { ROUNDS, COMMON_RULES } from './game/rounds.js';
import { DIFFICULTIES } from './cards.js';
import { backupNow } from './backup.js';
import os from 'node:os';
import crypto from 'node:crypto';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
};

/**
 * Limiteur « par échecs » : seules les tentatives ratées (code de partie inconnu, mauvais mot de passe) comptent.
 * Ainsi 30 étudiants qui rejoignent depuis le même Wi-Fi (donc la même adresse IP) ne se bloquent jamais entre eux,
 * tandis qu'une devinette de codes ou de mot de passe est freinée.
 */
class RateLimiter {
  constructor() { this.hits = new Map(); }
  #recent(key, now) {
    const arr = (this.hits.get(key) || []).filter((t) => now - t < 60000);
    this.hits.set(key, arr);
    return arr;
  }
  blocked(bucket, ip, max) { return this.#recent(`${bucket}:${ip}`, Date.now()).length >= max; }
  record(bucket, ip) {
    const now = Date.now();
    this.#recent(`${bucket}:${ip}`, now).push(now);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!v.length || now - v[v.length - 1] > 60000) this.hits.delete(k);
  }
}

export function createHttpServer({ service, hub, config, log = console }) {
  const limiter = new RateLimiter();
  const secHeaders = () => (config.isProduction ? { ...SECURITY_HEADERS, 'Strict-Transport-Security': 'max-age=31536000' } : SECURITY_HEADERS);
  const meta = () => ({
    rounds: ROUNDS, commonRules: COMMON_RULES, families: service.cards.families,
    difficulties: Object.entries(DIFFICULTIES).map(([id, d]) => ({ id, label: d.label, rank: d.rank })),
    defaults: { turnSeconds: config.game.turnSeconds, turnsPerRound: config.game.turnsPerRound, agendaMinutes: config.game.agendaMinutes },
    limits: config.game.limits, requiresPassword: !!config.organizerPassword, cardCount: service.cards.cards.length,
  });

  // Derrière un proxy de confiance (TRUST_PROXY=1) on lit l'adresse ajoutée par CE proxy : l'entrée de droite, pas celle de gauche
  // que le client peut falsifier.
  const clientIp = (req) => {
    if (config.trustProxy) {
      const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
      const hops = config.trustProxyHops || 1;
      if (xff.length) return xff[Math.max(0, xff.length - hops)];
    }
    return req.socket.remoteAddress || 'unknown';
  };

  function sendJson(res, status, body) {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...secHeaders() });
    res.end(data);
  }

  async function readBody(req, limit = 16 * 1024) {
    let size = 0;
    const chunks = [];
    for await (const ch of req) {
      size += ch.length;
      if (size > limit) throw new GameError('too_large', 'Requête trop volumineuse.', 413);
      chunks.push(ch);
    }
    if (!size) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new GameError('bad_json', 'Corps JSON invalide.'); }
  }

  // Les jetons ne circulent QUE dans l'en-tête Authorization (jamais dans l'URL, qui finit dans les journaux des proxys).
  const bearer = (req) => {
    const h = req.headers.authorization;
    return h?.startsWith('Bearer ') ? h.slice(7) : null;
  };

  // Comparaison à temps constant (empreintes de même longueur : la longueur du mot de passe ne fuit pas non plus).
  const digest = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest();
  const passwordOk = (given) => {
    if (!config.organizerPassword) return true;
    return crypto.timingSafeEqual(digest(given), digest(config.organizerPassword));
  };

  const tooMany = () => new GameError('rate_limited', 'Trop de tentatives échouées : patientez une minute avant de réessayer.', 429);

  async function handleApi(req, res, url) {
    const p = url.pathname;
    const m = req.method;
    const ip = clientIp(req);
    const rl = config.rateLimit;

    if (p === '/api/health' && m === 'GET') {
      service.store.countCards();                                  // la base répond-elle ?
      return sendJson(res, 200, { ok: true, time: Date.now(), uptime: Math.round(process.uptime()), db: true, version: config.version });
    }
    if (p === '/api/time' && m === 'GET') return sendJson(res, 200, { now: Date.now() });
    if (p === '/api/meta' && m === 'GET') return sendJson(res, 200, { ok: true, ...meta() });

    // Sauvegarde téléchargeable (hors site) : protégée par le mot de passe organisateur, absente sans mot de passe.
    if (p === '/api/backup' && m === 'GET') {
      if (!config.organizerPassword) throw new GameError('not_found', 'Route inconnue.', 404);
      if (limiter.blocked('auth', ip, rl.login)) throw tooMany();
      if (!passwordOk(bearer(req))) { limiter.record('auth', ip); throw new GameError('bad_password', 'Mot de passe organisateur incorrect.', 401); }
      const file = backupNow(service.store, fs.mkdtempSync(path.join(os.tmpdir(), 'tu-dl-')));
      const st = fs.statSync(file);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Content-Disposition': `attachment; filename="${path.basename(file)}"`, 'Cache-Control': 'no-store', ...secHeaders() });
      fs.createReadStream(file).pipe(res);
      res.on('close', () => { fs.rmSync(path.dirname(file), { recursive: true, force: true }); });
      return undefined;
    }

    if (p === '/api/games' && m === 'POST') {
      if (limiter.blocked('auth', ip, rl.login)) throw tooMany();
      const body = await readBody(req);
      if (!passwordOk(body.password)) { limiter.record('auth', ip); throw new GameError('bad_password', 'Mot de passe organisateur incorrect.', 401); }
      if (limiter.blocked('create', ip, rl.create)) throw tooMany();
      limiter.record('create', ip);
      const g = service.createGame({ settings: body.settings });
      return sendJson(res, 201, { ok: true, ...g });
    }

    const gm = p.match(/^\/api\/games\/([A-Za-z0-9]{3,12})\/(exists|join|state|events|action|organizer-login|tv\/state|tv\/events)$/);
    if (!gm) throw new GameError('not_found', 'Route inconnue.', 404);
    const code = gm[1].toUpperCase();
    const route = gm[2];

    // Routes qui révèlent l'existence d'un code : freinées après trop d'ÉCHECS (devinette de codes), jamais sur les succès.
    const probing = ['exists', 'join', 'tv/state', 'tv/events'].includes(route);
    if (probing && limiter.blocked('probe', ip, rl.join)) throw tooMany();
    try {
      return await routeGame(req, res, url, m, code, route, ip);
    } catch (e) {
      if (e instanceof GameError && e.code === 'not_found') limiter.record('probe', ip);
      throw e;
    }
  }

  async function routeGame(req, res, url, m, code, route, ip) {
    const rl = config.rateLimit;

    // Écran TV / vidéoprojecteur : public, lecture seule, vue strictement limitée aux informations non sensibles.
    if (route === 'tv/state' && m === 'GET') return sendJson(res, 200, { ok: true, view: service.tvView(code) });
    if (route === 'tv/events' && m === 'GET') {
      service.exists(code);
      if (hub.tvCount(code) >= config.maxTvPerGame) throw new GameError('too_many_screens', 'Trop d\'écrans TV connectés à cette partie.', 429);
      hub.subscribeTv(req, res, code);
      return undefined;
    }

    if (route === 'exists' && m === 'GET') return sendJson(res, 200, { ok: true, ...service.exists(code) });
    if (route === 'join' && m === 'POST') {
      const body = await readBody(req);
      const r = service.join(code, body.team, body.token);
      return sendJson(res, 200, { ok: true, ...r, view: service.view(code, r.token) });
    }
    if (route === 'organizer-login' && m === 'POST') {
      if (!config.organizerPassword) throw new GameError('no_password', 'Aucun mot de passe organisateur n\'est configuré : reprenez la partie depuis le navigateur où elle a été créée.', 403);
      if (limiter.blocked('auth', ip, rl.login)) throw tooMany();
      const body = await readBody(req);
      service.exists(code);
      if (!passwordOk(body.password)) { limiter.record('auth', ip); throw new GameError('bad_password', 'Mot de passe organisateur incorrect.', 401); }
      return sendJson(res, 200, { ok: true, organizerToken: service.organizerToken(code) });
    }
    if (route === 'state' && m === 'GET') return sendJson(res, 200, { ok: true, view: service.view(code, bearer(req)) });
    if (route === 'events' && m === 'GET') {
      const token = bearer(req);
      if (!service.authenticate(code, token)) throw new GameError('unauthorized', 'Session invalide ou expirée.', 401);
      hub.subscribe(req, res, code, token);
      return undefined;
    }
    if (route === 'action' && m === 'POST') {
      const body = await readBody(req);
      const { type, ...payload } = body;
      if (typeof type !== 'string') throw new GameError('bad_request', 'Action manquante.');
      const r = service.act(code, bearer(req), type, payload);
      return sendJson(res, 200, { ok: true, view: r.view });
    }
    throw new GameError('method_not_allowed', 'Méthode non autorisée.', 405);
  }

  function serveStatic(req, res, url) {
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end(); }
    if (rel.includes('\0')) { res.writeHead(400); return res.end(); }
    let file = path.join(config.publicDir, path.normalize(rel));
    if (!file.startsWith(config.publicDir)) { res.writeHead(403); return res.end(); }
    let st = null;
    try { st = fs.statSync(file); if (st.isDirectory()) { file = path.join(file, 'index.html'); st = fs.statSync(file); } } catch { st = null; }
    if (!st) {
      // Application monopage : toute route sans extension renvoie index.html
      if (path.extname(rel)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...secHeaders() }); return res.end('Introuvable'); }
      file = path.join(config.publicDir, 'index.html');
      st = fs.statSync(file);
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size,
      'Cache-Control': 'no-cache', 'Last-Modified': st.mtime.toUTCString(), ...secHeaders(),
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
    return undefined;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      return serveStatic(req, res, url);
    } catch (e) {
      if (e instanceof GameError) return sendJson(res, e.status, { ok: false, error: { code: e.code, message: e.message } });
      log.error?.('[http] erreur interne', e);
      if (!res.headersSent) return sendJson(res, 500, { ok: false, error: { code: 'internal', message: 'Erreur interne du serveur.' } });
      try { res.end(); } catch { /* ignore */ }
      return undefined;
    }
  });
  server.keepAliveTimeout = 65000;
  server.requestTimeout = 0; // les flux SSE restent ouverts
  return server;
}
