// Émulateur LOCAL de l'API Supabase pour les tests : sert public/ et traduit POST /rest/v1/rpc/<fonction> en appel SQL
// sur un PostgreSQL local, avec le rôle « anon » (mêmes droits que la clé publique Supabase) et l'en-tête x-forwarded-for.
// Ce n'est PAS PostgREST ni Supabase : il ne prouve pas le comportement d'un vrai projet (voir docs/TESTS_ET_LIMITES.md).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8788), DB = process.env.PGDB || 'tutest';
const TYPES = { p_code: 'text', p_team: 'int', p_token: 'text', p_password: 'text', p_settings: 'jsonb', p_device: 'text', p_type: 'text', p_payload: 'jsonb' };
const FUNCS = new Set(['tu_time', 'tu_health', 'tu_create_game', 'tu_exists', 'tu_join', 'tu_login', 'tu_state', 'tu_tv_state', 'tu_action']);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
let down = false;

function literal(v, type) {
  if (v === null || v === undefined) return 'NULL';
  const s = type === 'jsonb' ? JSON.stringify(v) : String(v);
  if (s.includes('$q$')) throw new Error('valeur refusée');
  return `$q$${s}$q$::${type}`;
}
function callRpc(name, args, headers) {
  return new Promise((resolve, reject) => {
    const parts = Object.entries(args || {}).map(([k, v]) => { if (!TYPES[k]) throw new Error('argument inconnu ' + k); return `${k} := ${literal(v, TYPES[k])}`; });
    const hdr = JSON.stringify(headers).replace(/'/g, "''");
    execFile('psql', ['-X', '-q', '-t', '-A', '-d', DB, '-c', 'set role anon', '-c', `select set_config('request.headers', '${hdr}', false)`, '-c', `select public.${name}(${parts.join(', ')})`],
      { maxBuffer: 4 << 20 }, (err, out, errout) => {
        if (err) return reject(new Error(errout || err.message));
        const lines = out.trim().split('\n'); resolve(JSON.parse(lines[lines.length - 1]));
      });
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (status, body, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
  try {
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      if (down) return send(503, { message: 'indisponible' });
      const name = url.pathname.slice('/rest/v1/rpc/'.length);
      if (!FUNCS.has(name)) return send(404, { code: 'PGRST202', message: 'Could not find the function' });
      let body = ''; for await (const c of req) body += c;
      const ip = String(req.headers['x-test-ip'] || req.socket.remoteAddress || '127.0.0.1').replace('::ffff:', '');
      return send(200, await callRpc(name, body ? JSON.parse(body) : {}, { 'x-forwarded-for': ip }));
    }
    if (url.pathname === '/__down') { down = url.searchParams.get('v') === '1'; return send(200, { down }); }
    if (url.pathname === '/config.js') return send(200, `window.TU_CONFIG={supabaseUrl:location.origin,anonKey:'test-anon-key'};`, MIME['.js']);
    let rel = decodeURIComponent(url.pathname); if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(root, 'public', rel);
    if (!file.startsWith(path.join(root, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(404, 'introuvable', 'text/plain');
    send(200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
  } catch (e) { send(500, { message: String(e.message).slice(0, 200) }); }
}).listen(PORT, '127.0.0.1', () => console.log('shim prêt ' + PORT));
