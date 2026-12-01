// Sauvegardes automatiques de la base SQLite : copie cohérente à chaud (VACUUM INTO), rotation, seulement si la base a changé.
import fs from 'node:fs';
import path from 'node:path';

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');

export function backupNow(store, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `timesup-${stamp()}.sqlite`);
  store.backupTo(file);
  return file;
}

export function pruneBackups(dir, keep) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^timesup-.*\.sqlite$/.test(f)).sort(); } catch { return 0; }
  const old = files.slice(0, Math.max(0, files.length - keep));
  for (const f of old) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
  return old.length;
}

export function startBackups({ store, dir, everyMinutes, keep, log = console }) {
  if (!everyMinutes || everyMinutes <= 0) return { stop() {} };
  let last = store.lastChange();
  const run = () => {
    try {
      const t = store.lastChange();
      if (t === last) return;           // rien de nouveau depuis la dernière sauvegarde
      last = t;
      const f = backupNow(store, dir);
      pruneBackups(dir, keep);
      log.info?.(`Sauvegarde : ${f}`);
    } catch (e) { log.error?.('Sauvegarde impossible', e.message); }
  };
  const h = setInterval(run, everyMinutes * 60000);
  h.unref?.();
  return { stop: () => clearInterval(h), run };
}
