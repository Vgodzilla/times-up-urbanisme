// 01. Page d'accueil
import { h, icon } from '../dom.js';
import { brand } from '../components.js';
import { sessions, getMeta } from '../api.js';

export async function mount(root, _p, ctx) {
  const meta = await getMeta();
  const last = sessions.last();
  const tones = ['a', 'b', 'c', 'd'];
  const tiles = meta.families.map((f, i) => h('div', { class: `tile ${tones[(i + (i >> 1)) % 4]}` }, icon(f.icon), h('b', null, f.label.replace(' et ', ' & '))));
  const resume = last ? h('button', { class: 'card soft row between', style: { width: '100%', textAlign: 'left' }, onClick: () => ctx.navigate(last.role === 'team' ? `/equipe/${last.code}` : `/organisateur/${last.code}`) },
    h('div', null, h('div', { class: 'eyebrow' }, 'Partie en cours sur cet appareil'), h('b', null, last.role === 'team' ? `Reprendre – partie ${last.code}, équipe ${last.team}` : `Reprendre – partie ${last.code} (organisateur)`)),
    icon('next')) : null;
  const el = h('main', { class: 'screen' },
    h('div', { class: 'topbar' }, brand('Journée Premier Emploi')),
    h('div', { class: 'stack-lg', style: { flex: 1 } },
      h('div', { class: 'home-hero' }, h('div', { class: 'eyebrow' }, 'Jeu pédagogique · 2 équipes · 30 minutes'),
        h('h1', null, 'Time\'s Up', h('br'), 'Urbanisme & Territoires'),
        h('p', { class: 'muted' }, '40 termes à faire deviner en 3 manches : description, un seul mot, mime. Un téléphone par équipe, un écran pour toute la salle.')),
      resume,
      h('div', { class: 'home-cta' },
        h('button', { class: 'btn primary lg block', onClick: () => ctx.navigate('/creer') }, icon('desktop'), 'Créer une partie'),
        h('button', { class: 'btn soft lg block', onClick: () => ctx.navigate('/rejoindre') }, icon('phone'), 'Rejoindre une partie'),
        h('a', { class: 'link center small', href: '#/tv', 'data-nav': true }, 'Afficher sur un écran TV / vidéoprojecteur')),
      h('div', { class: 'tiles', 'aria-label': 'Les 8 familles de termes' }, tiles)),
    h('p', { class: 'xs muted center', style: { marginTop: '24px' } }, 'Aucune installation : ouvrez le lien, saisissez le code, choisissez votre équipe.'));
  root.append(el);
  return { destroy: () => el.remove() };
}
