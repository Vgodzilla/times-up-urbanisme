// Générateur de QR code (mode octets, correction d'erreur M, versions 1 à 9 (jusqu'à 180 octets)), sans dépendance.
// Le QR code n'est qu'un complément : le lien et le code de partie restent le moyen principal de rejoindre.

// [mots de code de données, mots de correction par bloc, [nb blocs, taille données]…] pour le niveau M
const SPEC = [
  null,
  [16, 10, [[1, 16]]], [28, 16, [[1, 28]]], [44, 26, [[1, 44]]], [64, 18, [[2, 32]]], [86, 24, [[2, 43]]],
  [108, 16, [[4, 27]]], [124, 18, [[4, 31]]], [154, 22, [[2, 38], [2, 39]]], [182, 22, [[3, 36], [2, 37]]],
];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

// --- corps de Galois GF(256), polynôme 0x11D
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11D; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; }
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function rsGenerator(deg) {
  let g = [1];
  for (let i = 0; i < deg; i++) {
    const n = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { n[j] ^= g[j]; n[j + 1] ^= mul(g[j], EXP[i]); }
    g = n;
  }
  return g;
}
function rsRemainder(data, deg) {
  const gen = rsGenerator(deg); const res = new Array(deg).fill(0);
  for (const b of data) {
    const f = b ^ res.shift(); res.push(0);
    if (f) for (let i = 0; i < deg; i++) res[i] ^= mul(gen[i + 1], f);
  }
  return res;
}

const bch = (v, poly, topBits, shift) => { let r = v << shift; for (let i = topBits; i >= 0; i--) if ((r >>> (i + shift)) & 1) r ^= poly << i; return r; };

function encodeData(bytes, ver) {
  const [dataCw, ecLen, groups] = SPEC[ver];
  const bits = [];
  const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const cw = [];
  for (let i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xEC; cw.length < dataCw; pad ^= 0xEC ^ 0x11) cw.push(pad);
  // découpage en blocs + correction d'erreur, puis entrelacement
  const blocks = []; let pos = 0;
  for (const [n, size] of groups) for (let i = 0; i < n; i++) { const d = cw.slice(pos, pos + size); pos += size; blocks.push({ d, e: rsRemainder(d, ecLen) }); }
  const out = [];
  const maxD = Math.max(...blocks.map((b) => b.d.length));
  for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

function buildMatrix(ver, codewords) {
  const size = ver * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));   // modules réservés (fonction)
  const set = (x, y, v) => { m[y][x] = v; fn[y][x] = true; };
  // motifs de repérage
  const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const x = cx + dx, y = cy + dy; if (x < 0 || y < 0 || x >= size || y >= size) continue;
    const d = Math.max(Math.abs(dx), Math.abs(dy)); set(x, y, d !== 2 && d !== 4);
  } };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  // alignements
  const al = ALIGN[ver];
  for (const cy of al) for (const cx of al) {
    if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  // timing
  for (let i = 8; i < size - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  // réservation format + version
  const drawFormat = (mask) => {
    const data = (0b00 << 3) | mask;                         // niveau M = 00
    const bitsF = ((data << 10) | bch(data, 0x537, 4, 10)) ^ 0x5412;
    const b = (i) => ((bitsF >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, b(i));
    set(8, 7, b(6)); set(8, 8, b(7)); set(7, 8, b(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, b(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, b(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, b(i));
    set(8, size - 8, true);
  };
  drawFormat(0);
  if (ver >= 7) {
    const v = (ver << 12) | bch(ver, 0x1F25, 5, 12);
    for (let i = 0; i < 18; i++) { const bit = ((v >>> i) & 1) === 1; const a = size - 11 + (i % 3), b = Math.floor(i / 3); set(a, b, bit); set(b, a, bit); }
  }
  // placement des données en zigzag
  const bits = []; for (const c of codewords) for (let i = 7; i >= 0; i--) bits.push((c >>> i) & 1);
  let k = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - v : v;
      if (!fn[y][x] && k < bits.length) m[y][x] = bits[k++] === 1;
    }
  }
  return { m, fn, size, drawFormat };
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x, y) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function penalty(m, size) {
  let p = 0;
  const line = (get) => {
    for (let a = 0; a < size; a++) {
      let run = 1;
      for (let b = 1; b < size; b++) { if (get(a, b) === get(a, b - 1)) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; }
      for (let b = 0; b + 10 < size; b++) {
        const w = []; for (let i = 0; i < 11; i++) w.push(get(a, b + i) ? 1 : 0); const s = w.join('');
        if (s === '10111010000' || s === '00001011101') p += 40;
      }
    }
  };
  line((a, b) => m[a][b]); line((a, b) => m[b][a]);
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = m[y][x]; if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) p += 3; }
  let dark = 0; for (const r of m) for (const c of r) if (c) dark++;
  p += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return p;
}

/** Retourne { size, get(x, y) } ou lève une erreur si le texte est trop long (> 180 octets). */
export function makeQr(text, forceMask = null) {
  const bytes = [...new TextEncoder().encode(text)];
  const ver = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((v) => bytes.length <= SPEC[v][0] - 2);
  if (!ver) throw new Error('Texte trop long pour le QR code');
  const base = buildMatrix(ver, encodeData(bytes, ver));
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    // Masques 1, 2 et 3 écartés : le décodeur OpenCV de référence échouait sur certains contenus avec eux (symbole valide, lecteur fragile).
    // Les masques 0, 4, 5, 6, 7 ont décodé sans échec sur tous les essais (voir tests/qr.test.js et tests/qr_decode.py).
    if (forceMask !== null ? mask !== forceMask : [1, 2, 3].includes(mask)) continue;
    const m = base.m.map((r) => r.slice());
    for (let y = 0; y < base.size; y++) for (let x = 0; x < base.size; x++) if (!base.fn[y][x] && MASKS[mask](x, y)) m[y][x] = !m[y][x];
    // le format dépend du masque : on le redessine sur la copie
    const tmp = { m, fn: base.fn, size: base.size };
    const setF = (x, y, v) => { m[y][x] = v; };
    const data = mask; const bitsF = ((data << 10) | bch(data, 0x537, 4, 10)) ^ 0x5412; const b = (i) => ((bitsF >>> i) & 1) === 1; const size = base.size;
    for (let i = 0; i <= 5; i++) setF(8, i, b(i)); setF(8, 7, b(6)); setF(8, 8, b(7)); setF(7, 8, b(8));
    for (let i = 9; i < 15; i++) setF(14 - i, 8, b(i));
    for (let i = 0; i < 8; i++) setF(size - 1 - i, 8, b(i));
    for (let i = 8; i < 15; i++) setF(8, size - 15 + i, b(i));
    setF(8, size - 8, true);
    const sc = penalty(tmp.m, size);
    if (!best || sc < best.sc) best = { sc, m, mask };
  }
  return { size: base.size, version: ver, mask: best.mask, get: (x, y) => best.m[y][x] };
}

/** SVG prêt à insérer (marge de 4 modules, contraste maximal : modules marine sur fond blanc). */
export function qrSvg(text, { dark = '#244B70', light = '#FFFFFF', label = 'QR code' } = {}) {
  const q = makeQr(text), pad = 4, n = q.size + pad * 2;
  let d = '';
  for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.get(x, y)) d += `M${x + pad} ${y + pad}h1v1h-1z`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(ns, 'rect'); bg.setAttribute('width', n); bg.setAttribute('height', n); bg.setAttribute('fill', light);
  const path = document.createElementNS(ns, 'path'); path.setAttribute('d', d); path.setAttribute('fill', dark);
  svg.append(bg, path);
  return svg;
}
