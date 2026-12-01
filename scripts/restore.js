// Restauration : node scripts/restore.js <fichier-de-sauvegarde>   — ARRÊTER le serveur avant.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import config from '../config.js';

const src = process.argv[2];
if (!src || !fs.existsSync(src)) { console.error('Usage : node scripts/restore.js <fichier .sqlite>'); process.exit(1); }
const check = new DatabaseSync(src);
const n = check.prepare('SELECT COUNT(*) n FROM games').get().n;
const ok = check.prepare('PRAGMA integrity_check').get().integrity_check;
check.close();
if (ok !== 'ok') { console.error('Sauvegarde corrompue :', ok); process.exit(1); }
if (fs.existsSync(config.dbPath)) fs.copyFileSync(config.dbPath, `${config.dbPath}.avant-restauration`);
for (const ext of ['-wal', '-shm']) fs.rmSync(config.dbPath + ext, { force: true });
fs.copyFileSync(src, config.dbPath);
console.log(`Base restaurée depuis ${src} (${n} partie(s)). Ancienne base conservée : ${config.dbPath}.avant-restauration`);
