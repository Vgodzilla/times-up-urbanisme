// QR code : structure + décodage réel par OpenCV (ignoré si python3/cv2 est absent, avec message explicite).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeQr } from '../public/js/qr.js';

const dump = (t) => { const q = makeQr(t); const rows = []; for (let y = 0; y < q.size; y++) { let r = ''; for (let x = 0; x < q.size; x++) r += q.get(x, y) ? '1' : '0'; rows.push(r); } return { t, v: q.version, rows }; };

test('QR : tailles, motifs de repérage et rejet des textes trop longs', () => {
  const q = makeQr('https://exemple.fr/j/ABCDE');
  assert.equal(q.size, q.version * 4 + 17);
  for (const [ox, oy] of [[0, 0], [q.size - 7, 0], [0, q.size - 7]]) {
    for (let i = 0; i < 7; i++) for (const [x, y] of [[ox + i, oy], [ox + i, oy + 6], [ox, oy + i], [ox + 6, oy + i]]) assert.ok(q.get(x, y), 'bordure du repère');
    assert.ok(q.get(ox + 3, oy + 3), 'centre du repère'); assert.ok(!q.get(ox + 1, oy + 1), 'anneau clair');
  }
  assert.equal(makeQr('x'.repeat(180)).version, 9);
  assert.throws(() => makeQr('x'.repeat(181)), /trop long/);
});

test('QR : 230 contenus (toutes les versions 1 à 9, URL réalistes) relus par OpenCV', (t) => {
  const py = spawnSync('python3', ['-c', 'import cv2, numpy'], { encoding: 'utf8' });
  if (py.status !== 0) { t.skip('python3 + opencv absents : décodage non exécuté sur cette machine'); return; }
  let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const AL = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', items = [];
  for (let i = 0; i < 150; i++) {
    const host = ['timesup-urbanisme.onrender.com', 'jeu.exemple.fr', `192.168.1.${Math.floor(rnd() * 250)}:3000`, 'x.io'][i % 4];
    const code = Array.from({ length: 5 }, () => AL[Math.floor(rnd() * 32)]).join('');
    items.push(dump(`${i % 2 ? 'https' : 'http'}://${host}/j/${code}${i % 5 === 0 ? '/' + 'z'.repeat(Math.floor(rnd() * 110)) : ''}`));
  }
  for (let n = 1; n <= 180; n += 3) items.push(dump(('Q' + 'abc12'.repeat(40)).slice(0, n)));
  for (const n of [5, 14, 15, 26, 27, 42, 43, 62, 63, 84, 85, 106, 107, 122, 123, 152, 153, 180]) items.push(dump(('https://x.fr/' + 'k'.repeat(n)).slice(0, n)));
  const versions = new Set(items.map((i) => i.v));
  assert.deepEqual([...versions].sort(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qr-')), 'qr.json'); fs.writeFileSync(f, JSON.stringify(items));
  const r = spawnSync('python3', [path.join(path.dirname(fileURLToPath(import.meta.url)), 'qr_decode.py'), f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`${items.length}/${items.length} décodés`));
});
