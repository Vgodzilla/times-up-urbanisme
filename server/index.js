// Point d'entrée : node server/index.js
import os from 'node:os';
import { createApp } from './app.js';

const log = {
  error: (...a) => console.error(new Date().toISOString(), '[erreur]', ...a),
  info: (...a) => console.log(new Date().toISOString(), '[info]', ...a),
  warn: (...a) => console.warn(new Date().toISOString(), '[alerte]', ...a),
};

process.on('uncaughtException', (e) => log.error('uncaughtException', e));
process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));

let app;
try { app = createApp({ logger: log }); } catch (e) {
  log.error(e.message);
  process.exit(1);   // configuration refusée (ex. mot de passe organisateur absent en production)
}
const port = await app.listen();
const purged = app.service.purge(app.config.purgeAfterDays);

log.info(`Time's Up Urbanisme & Territoires prêt – port ${port}`);
log.info(`Base SQLite : ${app.config.dbPath}${purged ? ` (${purged} ancienne(s) partie(s) purgée(s))` : ''}`);
log.info(`Organisateur : http://localhost:${port}/creer`);
for (const list of Object.values(os.networkInterfaces())) {
  for (const ni of list || []) if (ni.family === 'IPv4' && !ni.internal) log.info(`Sur le réseau local : http://${ni.address}:${port}`);
}
if (app.config.isProduction && !process.env.DB_PATH) log.warn('DB_PATH non défini en production : vérifiez que le dossier data/ est sur un stockage PERSISTANT, sinon les parties seront perdues à chaque redéploiement.');
if (!app.config.organizerPassword) log.warn('ORGANIZER_PASSWORD non défini : n\'importe qui connaissant l\'adresse peut créer une partie.');

const stop = async () => { log.info('Arrêt en cours…'); await app.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
