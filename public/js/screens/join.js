// 03. Rejoindre une partie · 05. Choix de l'équipe
import { h, icon, toast, clear } from '../dom.js';
import { api, sessions } from '../api.js';
import { brand } from '../components.js';

export async function mount(root, { code: codeParam }, ctx) {
  let code = (codeParam || '').toUpperCase();
  let info = null, error = '', busy = false;
  const host = h('main', { class: 'screen' });
  root.append(host);

  async function check(c) {
    busy = true; error = ''; draw();
    try {
      info = await api(`/api/games/${c}/exists`);
      code = c;
      // appareil déjà inscrit dans cette partie : reprise directe
      const s = sessions.team(code);
      if (s) { ctx.navigate(`/equipe/${code}`, true); return; }
    } catch (e) { info = null; error = e.code === 'not_found' ? 'Aucune partie avec ce code. Vérifiez les 5 caractères.' : e.message; }
    busy = false; draw();
  }

  async function join(team) {
    if (busy) return;
    busy = true; error = ''; draw();
    try {
      const r = await api(`/api/games/${code}/join`, { method: 'POST', body: { team } });
      sessions.setTeam(code, { team, token: r.token });
      ctx.navigate(`/equipe/${code}`, true);
    } catch (e) {
      error = e.message; busy = false;
      if (e.code === 'team_taken' || e.code === 'game_full') { try { info = await api(`/api/games/${code}/exists`); } catch { /* ignore */ } }
      draw();
    }
  }

  function codeStep() {
    const input = h('input', { class: 'input code-input', inputmode: 'text', autocapitalize: 'characters', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', maxLength: 5, placeholder: 'XXXXX', 'aria-label': 'Code de partie', value: code });
    input.addEventListener('input', () => { input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (input.value.length === 5) check(input.value); });
    setTimeout(() => !code && input.focus(), 50);
    return h('div', { class: 'stack-lg', style: { flex: 1 } },
      h('div', null, h('div', { class: 'eyebrow' }, 'Étape 1 sur 2'), h('h1', { style: { marginTop: '6px' } }, 'Rejoindre une partie'), h('p', { class: 'muted', style: { marginTop: '8px' } }, 'Saisissez le code à 5 caractères affiché par l\'organisateur.')),
      h('div', { class: 'field' }, input),
      error ? h('div', { class: 'error-box', role: 'alert' }, error) : null,
      h('button', { class: 'btn primary lg block', disabled: busy, onClick: () => input.value.length >= 3 && check(input.value) }, busy ? 'Vérification…' : 'Continuer'));
  }

  function teamStep() {
    const taken = (t) => info.teams[t].taken;
    const btn = (t) => h('button', { class: 'team-btn', disabled: busy || taken(t), onClick: () => join(t) },
      h('div', { class: `team-badge t${t}` }, t),
      h('div', { class: 'grow' }, h('b', null, `Équipe ${t}`), h('span', { class: 'small muted' }, taken(t) ? 'Déjà connectée sur un autre téléphone' : 'Place libre – un seul téléphone par équipe')),
      taken(t) ? icon('check') : icon('next'));
    const full = taken(1) && taken(2);
    return h('div', { class: 'stack-lg', style: { flex: 1 } },
      h('div', null, h('div', { class: 'eyebrow' }, `Étape 2 sur 2 · Partie ${code}`), h('h1', { style: { marginTop: '6px' } }, 'Choisissez votre équipe'),
        h('p', { class: 'muted', style: { marginTop: '8px' } }, 'Un seul téléphone par équipe : désignez qui tiendra l\'appareil.')),
      h('div', { class: 'team-pick' }, btn(1), btn(2)),
      full ? h('div', { class: 'info-box' }, 'Les deux équipes sont déjà connectées. Si votre téléphone s\'est déconnecté, demandez à l\'organisateur de libérer votre place.') : null,
      error ? h('div', { class: 'error-box', role: 'alert' }, error) : null,
      h('button', { class: 'btn ghost block', onClick: () => { info = null; error = ''; code = ''; draw(); } }, icon('prev'), 'Changer de code'));
  }

  function draw() {
    clear(host).append(h('div', { class: 'topbar' }, brand(), h('button', { class: 'btn ghost sm', onClick: () => ctx.navigate('/') }, icon('prev'), 'Accueil')), info ? teamStep() : codeStep());
  }
  draw();
  if (code.length >= 3) check(code);
  return { destroy: () => host.remove() };
}
