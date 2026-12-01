// Point d'entrée du client : routeur minimal par « # » (compatible GitHub Pages, sans réécriture d'URL) + écrans.
import { h, toast } from './dom.js';
import { getMeta } from './api.js';

const routes = [
  [/^\/?$/, () => import('./screens/home.js'), () => ({})],
  [/^\/creer\/?$/, () => import('./screens/create.js'), () => ({})],
  [/^\/(?:rejoindre|j)(?:\/([A-Za-z0-9]{3,12}))?\/?$/, () => import('./screens/join.js'), (m) => ({ code: m[1] })],
  [/^\/organisateur\/([A-Za-z0-9]{3,12})\/?$/, () => import('./screens/admin.js'), (m) => ({ code: m[1].toUpperCase() })],
  [/^\/tv(?:\/([A-Za-z0-9]{3,12}))?\/?$/, () => import('./screens/tv.js'), (m) => ({ code: m[1] ? m[1].toUpperCase() : '' })],
  [/^\/equipe\/([A-Za-z0-9]{3,12})\/?$/, () => import('./screens/team.js'), (m) => ({ code: m[1].toUpperCase() })],
];

const app = document.getElementById('app');
let current = null, token = 0, lastPath = null;

export function navigate(path, replace = false) {
  const target = '#' + path;
  if (replace) history.replaceState({}, '', location.pathname + location.search + target); else if (location.hash !== target) history.pushState({}, '', location.pathname + location.search + target);
  render();
}
const ctx = { navigate };

async function render() {
  const my = ++token;
  try { current?.destroy?.(); } catch { /* ignore */ }
  current = null;
  app.replaceChildren();
  const path = location.hash.replace(/^#/, '') || '/';
  lastPath = path;
  const hit = routes.find(([re]) => re.test(path));
  if (!hit) { navigate('/', true); return; }
  try {
    await getMeta();
    const mod = await hit[1]();
    if (my !== token) return;
    const inst = await mod.mount(app, hit[2](path.match(hit[0])), ctx);
    if (my !== token) { inst?.destroy?.(); return; }
    current = inst;
    window.scrollTo(0, 0);
  } catch (e) {
    console.error(e);
    app.replaceChildren(h('main', { class: 'screen' }, h('div', { class: 'stack center', style: { margin: 'auto' } },
      h('h2', null, 'Connexion au serveur impossible'), h('p', { class: 'muted' }, 'Vérifiez votre réseau puis réessayez.'),
      h('button', { class: 'btn primary', onClick: () => location.reload() }, 'Réessayer'))));
  }
}

window.addEventListener('popstate', render);
window.addEventListener('hashchange', () => { if (location.hash.replace(/^#/, '') !== lastPath) render(); });
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-nav]');
  if (a) { e.preventDefault(); navigate(a.getAttribute('href').replace(/^#/, '')); }
});
render();
