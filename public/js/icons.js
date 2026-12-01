// Pictogrammes linéaires (viewBox 48×48, trait uniforme).
const P = {
  city: '<path d="M5 43V20h12v23M17 43V7h15v36M32 43V24h11v19M3 43h42"/><path d="M22 14h5M22 21h5M22 28h5M22 35h5M9 27h4M9 34h4M36 31h3M36 37h3"/>',
  leaf: '<path d="M9 39C8 20 21 9 41 7c1 21-9 32-25 32"/><path d="M6 43c6-11 14-19 26-25"/><path d="M20 30c4 0 8-1 11-4"/>',
  tram: '<rect x="10" y="9" width="28" height="27" rx="7"/><path d="M10 22h28M24 9V4M17 4h14"/><circle cx="17" cy="29" r="1.8"/><circle cx="31" cy="29" r="1.8"/><path d="M15 44l4-8M33 44l-4-8M6 44h36"/>',
  house: '<path d="M4 24 24 7l20 17"/><path d="M9 20v23h30V20"/><rect x="20" y="29" width="8" height="14"/><path d="M33 12V7h4v9"/>',
  map: '<path d="M4 11l13-4 14 4 13-4v30l-13 4-14-4-13 4z"/><path d="M17 7v30M31 11v30"/><path d="M36 22c0 3-3 6-3 6s-3-3-3-6a3 3 0 0 1 6 0z"/>',
  wave: '<path d="M6 21 24 8l18 13"/><path d="M13 17v8M35 17v8"/><path d="M3 30c4-3 7-3 10 0s7 3 11 0 7-3 10 0 7 3 11 0"/><path d="M3 39c4-3 7-3 10 0s7 3 11 0 7-3 10 0 7 3 11 0"/>',
  people: '<path d="M5 8h24a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H16l-7 6v-6H5a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z"/><path d="M36 17h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3v6l-7-6H21a2 2 0 0 1-2-2v-4"/><path d="M10 14h14M10 20h9"/>',
  helmet: '<path d="M8 31a16 16 0 0 1 32 0"/><path d="M4 31h40v6H4z"/><path d="M24 13v11M17 15v9M31 15v9"/>',
  speech: '<path d="M6 8h36a2 2 0 0 1 2 2v22a2 2 0 0 1-2 2H22l-9 8v-8H6a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z"/><path d="M12 17h24M12 24h16"/>',
  one: '<circle cx="24" cy="24" r="19"/><path d="M19 18l6-5v22"/>',
  mime: '<path d="M16 26V11a3 3 0 0 1 6 0v11"/><path d="M22 22V8a3 3 0 0 1 6 0v14"/><path d="M28 22V11a3 3 0 0 1 6 0v18c0 9-6 14-13 14-5 0-8-3-11-8l-5-9a3 3 0 0 1 5-3l5 6"/>',
  check: '<path d="M8 25l11 11L40 12"/>',
  cross: '<path d="M11 11l26 26M37 11 11 37"/>',
  pause: '<path d="M16 10v28M32 10v28"/>',
  play: '<path d="M14 9l25 15-25 15z"/>',
  clock: '<circle cx="24" cy="24" r="18"/><path d="M24 13v11l7 5"/>',
  copy: '<rect x="15" y="15" width="26" height="26" rx="5"/><path d="M33 15v-2a5 5 0 0 0-5-5H12a5 5 0 0 0-5 5v16a5 5 0 0 0 5 5h3"/>',
  link: '<path d="M21 27a8 8 0 0 0 11 0l7-7a8 8 0 0 0-11-11l-3 3"/><path d="M27 21a8 8 0 0 0-11 0l-7 7a8 8 0 0 0 11 11l3-3"/>',
  trophy: '<path d="M14 6h20v14a10 10 0 0 1-20 0z"/><path d="M14 10H6c0 8 3 12 8 12M34 10h8c0 8-3 12-8 12M24 30v8M15 42h18M18 38h12"/>',
  eye: '<path d="M3 24s7-13 21-13 21 13 21 13-7 13-21 13S3 24 3 24z"/><circle cx="24" cy="24" r="6"/>',
  eyeOff: '<path d="M6 6l36 36"/><path d="M19 12c2-.7 3.5-1 5-1 14 0 21 13 21 13a37 37 0 0 1-6 7M31 36c-2.3 1-4.5 1.5-7 1.5C10 37.5 3 24.5 3 24.5S6 19 11 15"/>',
  wifiOff: '<path d="M6 6l36 36M4 18a30 30 0 0 1 12-6M44 18a30 30 0 0 0-14-6M10 26a20 20 0 0 1 8-5M38 26a20 20 0 0 0-6-4M17 33a10 10 0 0 1 14 0"/><circle cx="24" cy="40" r="1.5"/>',
  reset: '<path d="M8 24a16 16 0 1 0 5-11.5"/><path d="M8 6v8h8"/>',
  next: '<path d="M8 24h30M26 12l12 12-12 12"/>',
  prev: '<path d="M40 24H10M22 12 10 24l12 12"/>',
  flag: '<path d="M10 43V6M10 8h26l-5 9 5 9H10"/>',
  user: '<circle cx="24" cy="15" r="8"/><path d="M8 43c0-9 7-15 16-15s16 6 16 15"/>',
  users: '<circle cx="17" cy="16" r="7"/><path d="M4 41c0-8 6-13 13-13s13 5 13 13"/><circle cx="34" cy="18" r="5.5"/><path d="M33 29c7 0 11 4 11 12"/>',
  plus: '<path d="M24 8v32M8 24h32"/>',
  phone: '<rect x="12" y="3" width="24" height="42" rx="6"/><path d="M21 38h6"/>',
  desktop: '<rect x="4" y="7" width="40" height="27" rx="4"/><path d="M16 42h16M24 34v8"/>',
  info: '<circle cx="24" cy="24" r="19"/><path d="M24 22v12M24 15v1"/>',
  star: '<path d="m24 5 5.8 12 13.2 1.8-9.6 9.2 2.4 13L24 34.6 12.2 41l2.4-13L5 18.8 18.2 17z"/>',
  list: '<path d="M16 12h26M16 24h26M16 36h26M6 12h1M6 24h1M6 36h1"/>',
};

export function icon(name, extra = '') {
  const span = document.createElement('span');
  span.style.display = 'contents';
  span.innerHTML = `<svg class="ic ${extra}" viewBox="0 0 48 48" aria-hidden="true" focusable="false">${P[name] || P.info}</svg>`;
  return span.firstChild;
}
export const hasIcon = (n) => n in P;
