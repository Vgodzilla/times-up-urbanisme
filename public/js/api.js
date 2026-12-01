// Client : appels API, horloge synchronisée sur le serveur, session mémorisée, flux temps réel avec reconnexion.
export class ApiError extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status; }
}

// ---------- stockage (tolérant : navigation privée, quota…) ----------
const mem = new Map();
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return mem.get(k) ?? null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { mem.set(k, v); } },
  del(k) { try { localStorage.removeItem(k); } catch { mem.delete(k); } },
};
const readJson = (k) => { try { return JSON.parse(store.get(k) || 'null'); } catch { return null; } };

export const sessions = {
  team: (code) => readJson(`tu.team.${code}`),
  setTeam: (code, v) => { store.set(`tu.team.${code}`, JSON.stringify(v)); store.set('tu.last', JSON.stringify({ code, role: 'team' })); },
  clearTeam: (code) => store.del(`tu.team.${code}`),
  org: (code) => store.get(`tu.org.${code}`),
  setOrg: (code, token) => { store.set(`tu.org.${code}`, token); store.set('tu.last', JSON.stringify({ code, role: 'organizer' })); },
  clearOrg: (code) => store.del(`tu.org.${code}`),
  last() {
    const l = readJson('tu.last');
    if (!l) return null;
    if (l.role === 'team') { const s = sessions.team(l.code); return s ? { ...l, team: s.team } : null; }
    return sessions.org(l.code) ? l : null;
  },
  clearLast: () => store.del('tu.last'),
};

// ---------- configuration Supabase (public/config.js) ----------
const cfg = () => window.TU_CONFIG || {};
export const appUrl = (path) => `${location.origin}${location.pathname}#${path}`;   // liens à partager (site hébergé sous un sous-dossier GitHub Pages)

const ERR_NET = () => new ApiError('network', 'Connexion au serveur impossible. Vérifiez le réseau.', 0);
async function rpc(name, args) {
  const { supabaseUrl, anonKey } = cfg();
  if (!supabaseUrl || !anonKey) throw new ApiError('not_configured', 'Le site n\'est pas encore relié à Supabase (public/config.js).', 0);
  let res;
  try {
    res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/${name}`, {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', apikey: anonKey, ...(anonKey.startsWith('eyJ') ? { Authorization: `Bearer ${anonKey}` } : {}) },   // clé « publishable » (non JWT) : en-tête apikey seul
      body: JSON.stringify(args || {}),
    });
  } catch { throw ERR_NET(); }
  let data = null;
  try { data = await res.json(); } catch { /* corps vide */ }
  if (!res.ok) throw new ApiError(data?.code || 'http_' + res.status, data?.message || `Erreur ${res.status}`, res.status);
  if (data?.ok === false) throw new ApiError(data.error?.code || 'error', data.error?.message || 'Erreur', data.error?.status || 400);
  return data;
}

// identifiant de cet écran (pour compter les écrans TV connectés)
const device = (() => {
  let d = store.get('tu.device');
  if (!d) { d = Math.random().toString(36).slice(2, 12); store.set('tu.device', d); }
  return d;
})();

// ---------- horloge ----------
export const clock = {
  offset: 0, synced: false,
  now() { return Date.now() + this.offset; },
};
export async function syncClock(samples = 5) {
  let best = null;
  for (let i = 0; i < samples; i++) {
    try {
      const t0 = Date.now();
      const { now } = await rpc('tu_time');
      const t1 = Date.now();
      const rtt = t1 - t0;
      if (!best || rtt < best.rtt) best = { rtt, offset: now + rtt / 2 - t1 };
    } catch { /* on réessaiera */ }
  }
  if (best) { clock.offset = best.offset; clock.synced = true; }
}

// ---------- appels (mêmes chemins que l'ancienne API ; traduits en appels RPC Supabase) ----------
export async function api(path, { method = 'GET', body, token } = {}) {
  const m = path.match(/^\/api\/games(?:\/([A-Za-z0-9]+)\/([a-z\-/]+))?$/);
  if (path === '/api/games' && method === 'POST') return rpc('tu_create_game', { p_password: body?.password ?? '', p_settings: body?.settings || {} });
  if (m) {
    const [, code, sub] = m;
    if (sub === 'exists') return rpc('tu_exists', { p_code: code });
    if (sub === 'join') return rpc('tu_join', { p_code: code, p_team: body?.team, p_token: body?.token ?? null });
    if (sub === 'organizer-login') return rpc('tu_login', { p_code: code, p_password: body?.password ?? '' });
    if (sub === 'state') return rpc('tu_state', { p_code: code, p_token: token || '' });
    if (sub === 'tv/state') return rpc('tu_tv_state', { p_code: code, p_device: device });
    if (sub === 'action') { const { type, ...payload } = body || {}; return rpc('tu_action', { p_code: code, p_token: token || '', p_type: type, p_payload: payload }); }
  }
  throw new ApiError('bad_path', 'Appel inconnu : ' + path, 404);
}

let metaCache = null;
export async function getMeta() {
  if (metaCache) return metaCache;
  try { const r = await fetch('meta.json', { cache: 'no-cache' }); if (!r.ok) throw new Error(); metaCache = await r.json(); } catch { throw ERR_NET(); }
  return metaCache;
}

// ---------- rafraîchissement ----------
/**
 * Connexion « temps réel » par interrogation régulière (Supabase gratuit : pas de serveur à connexion longue).
 * Cadence ~1 s ; ralentie quand l'onglet est masqué ; relecture immédiate au retour de veille / réseau ; messages plus anciens ignorés ;
 * l'état 'lost' est signalé après 2 échecs consécutifs (ou hors-ligne), 'ok' dès qu'une lecture réussit.
 */
export function connectLive({ code, token = null, tv = false, onView, onStatus, onRevoked }) {
  let closed = false, lastView = null, fails = 0, timer = null, inflight = false, endTimer = null;
  const stateUrl = tv ? `/api/games/${code}/tv/state` : `/api/games/${code}/state`;

  const deliver = (view) => {
    if (!view || typeof view !== 'object') return;
    if (lastView && view.serverNow < lastView.serverNow) return;
    lastView = view; onView(view);
    // relecture juste après l'échéance du tour (le serveur termine alors le tour)
    clearTimeout(endTimer);
    if (view.active?.endsAt) { const wait = view.active.endsAt - clock.now() + 150; if (wait > 0 && wait < 400000) endTimer = setTimeout(refresh, wait); }
  };
  const next = (ms) => { clearTimeout(timer); if (!closed) timer = setTimeout(refresh, ms); };

  async function refresh() {
    if (closed || inflight) return;
    inflight = true;
    let delay = document.visibilityState === 'hidden' ? 4000 : 1000;
    try {
      const r = await api(stateUrl, { token });
      fails = 0; onStatus('ok'); deliver(r.view);
    } catch (e) {
      if (e.status === 401 || e.status === 404) { inflight = false; onRevoked?.(e); close(); return; }
      if (e.status === 429) delay = 5000;
      fails++; if (fails >= 2) onStatus('lost');
      delay = Math.max(delay, Math.min(5000, 800 * fails));
    }
    inflight = false;
    next(delay);
  }

  const onVisible = () => { if (document.visibilityState === 'visible' && !closed) refresh(); };
  const onOnline = () => { if (!closed) refresh(); };
  const onOffline = () => { if (!closed) onStatus('lost'); };
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onVisible);

  function close() {
    closed = true; clearTimeout(timer); clearTimeout(endTimer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('pageshow', onVisible);
  }
  refresh();
  return { close, refresh: () => { clearTimeout(timer); return refresh(); } };
}
