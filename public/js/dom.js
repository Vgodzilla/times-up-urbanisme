import { icon } from './icons.js';
export { icon };

const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'readOnly', 'maxLength']);

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

export const mmss = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export function toast(msg, kind = '') {
  const box = document.getElementById('toasts');
  const t = h('div', { class: `toast ${kind}`, role: 'status' }, msg);
  box.append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 4200 : 2400);
}

// ---------- minuteurs à l'écran (100 ms) : lisent l'heure serveur corrigée, jamais l'horloge locale brute ----------
const live = new Set();
setInterval(() => {
  for (const t of live) {
    if (!t.el.isConnected) { live.delete(t); continue; }
    t.update();
  }
}, 100);
export function bindLive(el, update) { const t = { el, update }; live.add(t); update(); return el; }

export function copyText(text) {
  const done = () => toast('Copié dans le presse-papiers');
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => fallback());
  else fallback();
  function fallback() {
    const ta = h('textarea', { style: { position: 'fixed', opacity: 0 } }); ta.value = text;
    document.body.append(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch { toast('Copie impossible : sélectionnez le texte manuellement', 'err'); }
    ta.remove();
  }
}

export const teamLabel = (t) => `Équipe ${t}`;
export const clear = (el) => { el.replaceChildren(); return el; };

// ---------- plein écran (organisateur et TV) ----------
export const canFullscreen = () => !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
export const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
export async function toggleFullscreen() {
  try {
    if (isFullscreen()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else await (document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen).call(document.documentElement);
  } catch { toast('Le plein écran n\'est pas disponible sur ce navigateur.', 'err'); }
}
