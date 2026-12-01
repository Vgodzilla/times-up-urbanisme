// Sauvegarde manuelle : node scripts/backup.js [dossier]   (utilisable pendant que le serveur tourne)
import path from 'node:path';
import config from '../config.js';
import { Store } from '../server/db.js';
import { backupNow } from '../server/backup.js';

const dir = process.argv[2] || config.backupDir || path.join(path.dirname(config.dbPath), 'backups');
const store = new Store(config.dbPath);
console.log('Sauvegarde créée :', backupNow(store, dir));
store.close();
