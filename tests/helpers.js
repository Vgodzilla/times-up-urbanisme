import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import baseConfig from '../config.js';
import { Store } from '../server/db.js';
import { loadCards } from '../server/cards.js';
import { GameService } from '../server/game/service.js';

export const silent = { error() {}, info() {}, warn() {} };
export const cards = loadCards(baseConfig.cardsFile);
export const tmpDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tu-')), 'test.sqlite');

export function makeService({ dbPath = ':memory:', start = 1_700_000_000_000, seedRng } = {}) {
  const clock = { t: start };
  let rng = seedRng;
  const store = new Store(dbPath);
  const svc = new GameService({
    store, cards, config: baseConfig, logger: silent, timers: false, now: () => clock.t,
    randomInt: rng ? (n) => { rng = (rng * 1664525 + 1013904223) % 4294967296; return rng % n; } : undefined,
  });
  return { svc, store, clock, advance: (ms) => { clock.t += ms; } };
}

/** Partie prête : deux équipes connectées. */
export function readyGame(env, settings) {
  const { svc } = env;
  const g = svc.createGame({ settings });
  const a = svc.join(g.code, 1), b = svc.join(g.code, 2);
  return { code: g.code, org: g.organizerToken, t1: a.token, t2: b.token, tok: { 1: a.token, 2: b.token } };
}

/** Amène la partie jusqu'au premier tour en cours (équipe 1 joue la manche 1). */
export function startFirstTurn(env, g) {
  env.svc.act(g.code, g.org, 'start_game');
  env.svc.act(g.code, g.org, 'launch_round');
  return env.svc.act(g.code, g.t1, 'start_turn').view;
}
