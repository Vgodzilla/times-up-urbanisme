// 02. Création de partie (organisateur)
import { h, icon, toast, clear } from '../dom.js';
import { api, getMeta, sessions } from '../api.js';
import { brand } from '../components.js';

const TOURS = Symbol('tours');

export async function mount(root, _p, ctx) {
  const meta = await getMeta();
  const lim = meta.limits;
  const st = { turnSeconds: meta.defaults.turnSeconds, turnsPerRound: [...meta.defaults.turnsPerRound] };
  let busy = false, error = '';
  const pw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Mot de passe organisateur' });
  const host = h('main', { class: 'screen' });
  root.append(host);

  const stepper = (get, set, min, max, step = 1, rawUnit = '') => {
    const unit = () => (rawUnit === TOURS ? (get() > 1 ? ' tours' : ' tour') : rawUnit);
    const out = h('output', { 'aria-live': 'polite' }, `${get()}${unit()}`);
    const upd = (d) => { set(Math.min(max, Math.max(min, get() + d))); out.textContent = `${get()}${unit()}`; refreshSummary(); };
    return h('div', { class: 'stepper' }, h('button', { type: 'button', 'aria-label': 'Diminuer', onClick: () => upd(-step) }, '−'), out, h('button', { type: 'button', 'aria-label': 'Augmenter', onClick: () => upd(step) }, '+'));
  };
  const summary = h('div', { class: 'info-box small' });
  function refreshSummary() {
    const mins = st.turnsPerRound.map((n) => (n * st.turnSeconds) / 60);
    summary.textContent = `Durée de jeu pure : ${mins.map((m) => `${m.toFixed(m % 1 ? 1 : 0)} min`).join(' + ')} = ${mins.reduce((a, b) => a + b, 0).toFixed(1)} min (hors transitions et débrief).`;
  }

  async function submit() {
    if (busy) return;
    busy = true; error = ''; draw();
    try {
      const r = await api('/api/games', { method: 'POST', body: { password: pw.value, settings: st } });
      sessions.setOrg(r.code, r.organizerToken);
      ctx.navigate(`/organisateur/${r.code}`);
    } catch (e) { error = e.message; busy = false; draw(); }
  }

  function draw() {
    clear(host).append(
      h('div', { class: 'topbar' }, brand(), h('button', { class: 'btn ghost sm', onClick: () => ctx.navigate('/') }, icon('prev'), 'Accueil')),
      h('div', { class: 'stack-lg', style: { flex: 1 } },
        h('div', null, h('div', { class: 'eyebrow' }, 'Espace organisateur'), h('h1', { style: { marginTop: '6px' } }, 'Créer une partie'), h('p', { class: 'muted', style: { marginTop: '8px' } }, 'Un code unique est généré. Vous pilotez ensuite toute la partie depuis cet ordinateur.')),
        meta.requiresPassword ? h('div', { class: 'field' }, h('label', null, 'Mot de passe organisateur'), pw) : null,
        h('div', { class: 'card stack' }, h('h3', null, 'Paramètres de la partie'), h('p', { class: 'small muted' }, 'Valeurs par défaut conformes à l\'animation de 30 minutes. Modifiables aussi dans la salle d\'attente.'),
          h('div', { class: 'row between' }, h('label', null, 'Durée d\'un tour'), stepper(() => st.turnSeconds, (v) => { st.turnSeconds = v; }, lim.turnSecondsMin, 120, 5, ' s')),
          meta.rounds.map((r, i) => h('div', { class: 'row between' }, h('label', null, `Manche ${r.number} – ${r.title}`), stepper(() => st.turnsPerRound[i], (v) => { st.turnsPerRound[i] = v; }, lim.turnsMin, lim.turnsMax, 1, TOURS))),
          summary),
        error ? h('div', { class: 'error-box', role: 'alert' }, error) : null,
        h('button', { class: 'btn primary lg block', disabled: busy, onClick: submit }, icon('plus'), busy ? 'Création…' : 'Créer la partie')));
    refreshSummary();
  }
  draw();
  return { destroy: () => host.remove() };
}
