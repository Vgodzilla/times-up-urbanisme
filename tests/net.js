// Utilitaires de test réseau : serveur réel sur port libre, client HTTP, abonné SSE (jeton dans l'en-tête Authorization).
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.js';
import { silent, tmpDb } from './helpers.js';

export const LIMITS = { turnSecondsMin: 1, turnSecondsMax: 300, turnsMin: 1, turnsMax: 40 };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function boot(extra = {}) {
  const app = createApp({ port: 0, host: '127.0.0.1', dbPath: tmpDb(), logger: silent, game: { limits: LIMITS }, ...extra });
  const port = await app.listen(0, '127.0.0.1');
  return { app, port, base: `http://127.0.0.1:${port}`, dbPath: app.config.dbPath };
}

export function client(base) {
  const call = async (method, path, { body, token } = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { call, get: (p, o) => call('GET', p, o), post: (p, body, token) => call('POST', p, { body, token }) };
}

/** Abonné SSE : conserve le texte brut reçu et la liste des états. */
export function sse(base, code, token, { tv = false } = {}) {
  const events = []; let raw = '';
  const req = tv ? http.get(`${base}/api/games/${code}/tv/events`) : http.get(`${base}/api/games/${code}/events`, { headers: { Authorization: `Bearer ${token}` } });
  const ready = new Promise((resolve, reject) => {
    req.on('response', (res) => {
      if (res.statusCode !== 200) return reject(new Error('SSE ' + res.statusCode));
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        raw += d; buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /event: (\w+)/.exec(block)?.[1]; const data = /data: (.*)/.exec(block)?.[1];
          if (ev === 'state') events.push(JSON.parse(data)); else if (ev) events.push({ __event: ev });
        }
      });
      resolve();
    });
    req.on('error', reject);
  });
  return { ready, events, raw: () => raw, last: () => [...events].reverse().find((e) => e.phase), close: () => req.destroy(),
    async until(pred, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { const v = this.last(); if (v && pred(v)) return v; await sleep(20); } throw new Error('délai dépassé en attendant l\'état SSE ; dernier : ' + this.last()?.phase); } };
}

export async function newGame(c, settings) {
  const r = await c.post('/api/games', { settings });
  assert.equal(r.status, 201);
  const code = r.body.code, org = r.body.organizerToken;
  const j1 = await c.post(`/api/games/${code}/join`, { team: 1 }), j2 = await c.post(`/api/games/${code}/join`, { team: 2 });
  assert.equal(j1.status, 200); assert.equal(j2.status, 200);
  return { code, org, t1: j1.body.token, t2: j2.body.token };
}
export const act = (c, g, token, type, extra = {}) => c.post(`/api/games/${g.code}/action`, { type, ...extra }, token);

