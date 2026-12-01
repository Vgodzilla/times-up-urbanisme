// Diffusion temps réel par Server-Sent Events (SSE) : le serveur pousse l'état de chaque rôle à chaque changement.
// Les actions des clients passent par POST (voir http.js). SSE se reconnecte automatiquement côté navigateur.
export class Hub {
  constructor(service, { heartbeatMs = 10000, log = console } = {}) {
    this.service = service;
    this.log = log;
    this.rooms = new Map(); // code -> Set<client>
    this.pending = new Set();
    this.disconnectTimers = new Map();
    service.presence = (code) => this.presence(code);
    this.unsub = service.onChange((code) => this.schedule(code));
    this.heartbeat = setInterval(() => this.ping(), heartbeatMs);
    this.heartbeat.unref?.();
  }

  presence(code) {
    const p = { 1: false, 2: false, organizer: false, tv: 0 };
    for (const c of this.rooms.get(code) || []) {
      if (c.auth.role === 'organizer') p.organizer = true;
      else if (c.auth.role === 'tv') p.tv++;
      else p[c.auth.team] = true;
    }
    return p;
  }

  #write(c, chunk) {
    try {
      if (c.res.writableEnded || c.res.destroyed) return false;
      c.res.write(chunk);
      return true;
    } catch { return false; }
  }

  tvCount(code) { return this.presence(code).tv; }

  /** Abonnement de l'écran TV : public, sans jeton, vue strictement limitée (voir GameService.projectTv). */
  subscribeTv(req, res, code) { return this.subscribe(req, res, code, null, { role: 'tv' }); }

  subscribe(req, res, code, token, forcedAuth = null) {
    const auth = forcedAuth || this.service.authenticate(code, token);
    if (!auth) return false;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1500\n\n');
    const client = { res, auth, token, code };
    if (!this.rooms.has(code)) this.rooms.set(code, new Set());
    this.rooms.get(code).add(client);
    const t = this.disconnectTimers.get(code);
    if (t) { clearTimeout(t); this.disconnectTimers.delete(code); }
    this.send(client);          // état immédiat pour le nouvel arrivant
    this.schedule(code);        // et mise à jour de la présence pour les autres
    const cleanup = () => {
      const room = this.rooms.get(code);
      if (!room || !room.delete(client)) return;
      if (!room.size) this.rooms.delete(code);
      // léger différé : évite de clignoter « déconnecté » lors d'un simple rafraîchissement de page
      setTimeout(() => this.schedule(code), 1200).unref?.();
    };
    req.on('close', cleanup);
    res.on('error', cleanup);
    return true;
  }

  #viewFor(client, project) {
    if (client.auth.role === 'tv') return this.service.tvView(client.code);
    return project ? project(client.auth) : this.service.view(client.code, client.token);
  }

  send(client) {
    const auth = client.auth.role === 'tv' ? client.auth : this.service.authenticate(client.code, client.token);
    if (!auth) {
      this.#write(client, 'event: revoked\ndata: {}\n\n');
      try { client.res.end(); } catch { /* ignore */ }
      this.rooms.get(client.code)?.delete(client);
      return;
    }
    client.auth = auth;
    this.#write(client, `event: state\ndata: ${JSON.stringify(this.#viewFor(client))}\n\n`);
  }

  schedule(code) {
    if (this.pending.has(code)) return;
    this.pending.add(code);
    setImmediate(() => { this.pending.delete(code); this.broadcast(code); });
  }

  broadcast(code) {
    const room = this.rooms.get(code);
    if (!room?.size) return;
    let project;
    try { project = this.service.projector(code); } catch (e) { this.log.error?.('broadcast', e.message); return; }
    for (const client of [...room]) {
      const auth = client.auth.role === 'tv' ? client.auth : this.service.authenticate(code, client.token);
      if (!auth) {
        this.#write(client, 'event: revoked\ndata: {}\n\n');
        try { client.res.end(); } catch { /* ignore */ }
        room.delete(client);
        continue;
      }
      client.auth = auth;
      if (!this.#write(client, `event: state\ndata: ${JSON.stringify(this.#viewFor(client, project))}\n\n`)) room.delete(client);
    }
  }

  ping() {
    const msg = `event: ping\ndata: ${JSON.stringify({ serverNow: Date.now() })}\n\n`;
    for (const room of this.rooms.values()) for (const c of [...room]) if (!this.#write(c, msg)) room.delete(c);
  }

  close() {
    clearInterval(this.heartbeat);
    this.unsub?.();
    for (const room of this.rooms.values()) for (const c of room) { try { c.res.end(); } catch { /* ignore */ } }
    this.rooms.clear();
  }
}
