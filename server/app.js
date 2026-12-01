// Assemblage de l'application (utilisé par index.js et par les tests).
import baseConfig from '../config.js';
import { Store } from './db.js';
import { loadCards } from './cards.js';
import { GameService } from './game/service.js';
import { Hub } from './realtime.js';
import { createHttpServer } from './http.js';
import { startBackups } from './backup.js';
import path from 'node:path';

export function createApp(overrides = {}) {
  const config = { ...baseConfig, ...overrides, game: { ...baseConfig.game, ...(overrides.game || {}) }, rateLimit: { ...baseConfig.rateLimit, ...(overrides.rateLimit || {}) } };
  const log = overrides.logger || console;
  assertProductionConfig(config);
  const cards = loadCards(config.cardsFile);
  const store = new Store(config.dbPath);
  const service = new GameService({ store, cards, config, logger: log, timers: overrides.timers ?? true, now: overrides.now });
  const hub = new Hub(service, { log, heartbeatMs: overrides.heartbeatMs ?? 10000 });
  const server = createHttpServer({ service, hub, config, log });

  const backups = overrides.backups === false ? { stop() {} } : startBackups({
    store, dir: config.backupDir || path.join(path.dirname(config.dbPath), 'backups'),
    everyMinutes: config.dbPath === ':memory:' ? 0 : config.backupEveryMinutes, keep: config.backupKeep, log,
  });

  return {
    config, store, service, hub, server, backups,
    listen(port = config.port, host = config.host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); service.recover(); resolve(server.address().port); });
      });
    },
    async close() {
      backups.stop();
      hub.close();
      service.shutdown();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(() => r()));
      store.close();
    },
  };
}

/** En production, un serveur public sans mot de passe organisateur est refusé : n'importe qui pourrait créer des parties. */
export function assertProductionConfig(config) {
  if (!config.isProduction || config.allowNoPassword) return;
  if (!config.organizerPassword) {
    throw new Error('ORGANIZER_PASSWORD est obligatoire en production (NODE_ENV=production). Définissez-le (8 caractères minimum).');
  }
  if (config.organizerPassword.length < (config.minPasswordLength || 8)) {
    throw new Error(`ORGANIZER_PASSWORD trop court : ${config.minPasswordLength} caractères minimum en production.`);
  }
}
