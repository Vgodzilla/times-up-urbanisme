// Accès SQLite (module intégré à Node 22 : node:sqlite). Tout est synchrone, donc atomique côté processus ;
// les écritures multi-tables sont de plus enveloppées dans une transaction.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY, term TEXT NOT NULL, family_id TEXT NOT NULL, family TEXT NOT NULL,
  difficulty TEXT NOT NULL, definition TEXT NOT NULL, example TEXT NOT NULL, job TEXT NOT NULL, position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS games (
  code TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  started_at INTEGER, finished_at INTEGER,
  organizer_token TEXT NOT NULL,
  phase TEXT NOT NULL,
  settings_json TEXT NOT NULL,
  round INTEGER NOT NULL DEFAULT 0,
  turns_played INTEGER NOT NULL DEFAULT 0,
  active_team INTEGER NOT NULL DEFAULT 1,
  last_turn_team INTEGER,
  turn_id INTEGER NOT NULL DEFAULT 0,
  turn_ends_at INTEGER,
  paused_remaining_ms INTEGER,
  card_seq INTEGER NOT NULL DEFAULT 0,
  deck_json TEXT NOT NULL DEFAULT '[]',
  passed_json TEXT NOT NULL DEFAULT '[]',
  debrief_json TEXT NOT NULL DEFAULT '{"selected":null,"focus":0}'
);
CREATE TABLE IF NOT EXISTS teams (
  game_code TEXT NOT NULL REFERENCES games(code) ON DELETE CASCADE,
  idx INTEGER NOT NULL CHECK (idx IN (1,2)),
  token TEXT NOT NULL, claimed_at INTEGER NOT NULL,
  PRIMARY KEY (game_code, idx)
);
CREATE TABLE IF NOT EXISTS turns (
  game_code TEXT NOT NULL REFERENCES games(code) ON DELETE CASCADE,
  turn_id INTEGER NOT NULL, round INTEGER NOT NULL, team INTEGER NOT NULL,
  started_at INTEGER NOT NULL, ended_at INTEGER, ended_reason TEXT,
  found_count INTEGER NOT NULL DEFAULT 0, passed_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_code, turn_id)
);
CREATE TABLE IF NOT EXISTS found_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_code TEXT NOT NULL REFERENCES games(code) ON DELETE CASCADE,
  round INTEGER NOT NULL, turn_id INTEGER NOT NULL, team INTEGER NOT NULL,
  card_id TEXT NOT NULL REFERENCES cards(id), found_at INTEGER NOT NULL,
  UNIQUE (game_code, round, card_id)   -- une carte ne peut être trouvée qu'une fois par manche
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_code TEXT NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL, payload_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_found_game ON found_cards(game_code, round);
CREATE INDEX IF NOT EXISTS idx_events_game ON events(game_code, id);
`;

export class Store {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;');
    const v = this.db.prepare('PRAGMA user_version').get().user_version;
    if (v === 0) {
      this.db.exec(SCHEMA);
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    } else if (v !== SCHEMA_VERSION) {
      throw new Error(`Version de base inattendue (${v}), attendue ${SCHEMA_VERSION}`);
    }
    this._stmts = new Map();
  }

  s(sql) {
    let st = this._stmts.get(sql);
    if (!st) { st = this.db.prepare(sql); this._stmts.set(sql, st); }
    return st;
  }

  /** Transaction atomique : tout ou rien. */
  tx(fn) {
    if (this._inTx) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this._inTx = true;
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* déjà annulée */ }
      throw e;
    } finally {
      this._inTx = false;
    }
  }

  close() { try { this.db.close(); } catch { /* ignore */ } }

  // ---------- cartes ----------
  seedCards(cards) {
    this.tx(() => {
      const st = this.s(`INSERT INTO cards (id, term, family_id, family, difficulty, definition, example, job, position)
        VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET term=excluded.term, family_id=excluded.family_id, family=excluded.family,
          difficulty=excluded.difficulty, definition=excluded.definition, example=excluded.example, job=excluded.job, position=excluded.position`);
      for (const c of cards) st.run(c.id, c.term, c.familyId, c.family, c.difficulty, c.definition, c.example, c.job, c.order);
    });
  }
  countCards() { return this.s('SELECT COUNT(*) n FROM cards').get().n; }

  // ---------- parties ----------
  codeExists(code) { return !!this.s('SELECT 1 FROM games WHERE code=?').get(code); }

  insertGame(g) {
    this.s(`INSERT INTO games (code, created_at, updated_at, organizer_token, phase, settings_json, active_team, debrief_json)
            VALUES (?,?,?,?,?,?,?,?)`).run(g.code, g.createdAt, g.updatedAt, g.organizerToken, g.phase,
      JSON.stringify(g.settings), g.activeTeam, JSON.stringify(g.debrief));
  }

  loadGame(code) {
    const r = this.s('SELECT * FROM games WHERE code=?').get(code);
    if (!r) return null;
    const teams = { 1: null, 2: null };
    for (const t of this.s('SELECT * FROM teams WHERE game_code=?').all(code)) {
      teams[t.idx] = { token: t.token, claimedAt: t.claimed_at };
    }
    return {
      code: r.code, createdAt: r.created_at, updatedAt: r.updated_at, startedAt: r.started_at, finishedAt: r.finished_at,
      organizerToken: r.organizer_token, phase: r.phase, settings: JSON.parse(r.settings_json),
      round: r.round, turnsPlayed: r.turns_played, activeTeam: r.active_team, lastTurnTeam: r.last_turn_team,
      turnId: r.turn_id, turnEndsAt: r.turn_ends_at, pausedRemainingMs: r.paused_remaining_ms, cardSeq: r.card_seq,
      deck: JSON.parse(r.deck_json), passed: JSON.parse(r.passed_json), debrief: { selected: null, focus: 0, tv: false, ...JSON.parse(r.debrief_json) }, teams,
    };
  }

  saveGame(g) {
    this.s(`UPDATE games SET updated_at=?, started_at=?, finished_at=?, phase=?, settings_json=?, round=?, turns_played=?,
      active_team=?, last_turn_team=?, turn_id=?, turn_ends_at=?, paused_remaining_ms=?, card_seq=?, deck_json=?, passed_json=?, debrief_json=?
      WHERE code=?`).run(g.updatedAt, g.startedAt ?? null, g.finishedAt ?? null, g.phase, JSON.stringify(g.settings), g.round,
      g.turnsPlayed, g.activeTeam, g.lastTurnTeam ?? null, g.turnId, g.turnEndsAt ?? null, g.pausedRemainingMs ?? null, g.cardSeq,
      JSON.stringify(g.deck), JSON.stringify(g.passed), JSON.stringify(g.debrief), g.code);
  }

  claimTeam(code, idx, token, ts) {
    this.s('INSERT INTO teams (game_code, idx, token, claimed_at) VALUES (?,?,?,?)').run(code, idx, token, ts);
  }
  releaseTeam(code, idx) { this.s('DELETE FROM teams WHERE game_code=? AND idx=?').run(code, idx); }

  insertTurn(code, turnId, round, team, ts) {
    this.s('INSERT INTO turns (game_code, turn_id, round, team, started_at) VALUES (?,?,?,?,?)').run(code, turnId, round, team, ts);
  }
  endTurnRow(code, turnId, ts, reason) {
    this.s('UPDATE turns SET ended_at=?, ended_reason=? WHERE game_code=? AND turn_id=?').run(ts, reason, code, turnId);
  }
  bumpTurn(code, turnId, field) {
    const col = field === 'found' ? 'found_count' : 'passed_count';
    this.s(`UPDATE turns SET ${col} = ${col} + 1 WHERE game_code=? AND turn_id=?`).run(code, turnId);
  }
  insertFound(code, round, turnId, team, cardId, ts) {
    this.s('INSERT INTO found_cards (game_code, round, turn_id, team, card_id, found_at) VALUES (?,?,?,?,?,?)')
      .run(code, round, turnId, team, cardId, ts);
  }

  scoreRows(code) { return this.s('SELECT round, team, COUNT(*) n FROM found_cards WHERE game_code=? GROUP BY round, team').all(code); }
  foundRows(code) {
    return this.s('SELECT round, turn_id, team, card_id, found_at FROM found_cards WHERE game_code=? ORDER BY id').all(code);
  }
  turnRows(code) { return this.s('SELECT * FROM turns WHERE game_code=? ORDER BY turn_id').all(code); }
  lastEndedTurn(code) {
    return this.s('SELECT * FROM turns WHERE game_code=? AND ended_at IS NOT NULL ORDER BY turn_id DESC LIMIT 1').get(code) || null;
  }
  foundInTurn(code, turnId) {
    return this.s('SELECT card_id FROM found_cards WHERE game_code=? AND turn_id=? ORDER BY id').all(code, turnId).map((r) => r.card_id);
  }

  resetGameData(code) {
    this.s('DELETE FROM found_cards WHERE game_code=?').run(code);
    this.s('DELETE FROM turns WHERE game_code=?').run(code);
  }

  logEvent(code, ts, type, payload) {
    this.s('INSERT INTO events (game_code, ts, type, payload_json) VALUES (?,?,?,?)').run(code, ts, type, payload ? JSON.stringify(payload) : null);
  }
  recentEvents(code, limit = 50) {
    return this.s('SELECT ts, type, payload_json FROM events WHERE game_code=? ORDER BY id DESC LIMIT ?').all(code, limit)
      .map((e) => ({ ts: e.ts, type: e.type, payload: e.payload_json ? JSON.parse(e.payload_json) : null }));
  }

  /** Copie cohérente de la base (utilisable à chaud) dans un nouveau fichier. */
  backupTo(file) {
    if (fs.existsSync(file)) throw new Error('Le fichier de sauvegarde existe déjà');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    return file;
  }
  lastChange() { return this.s('SELECT COALESCE(MAX(updated_at), 0) t FROM games').get().t; }

  activeRunningGames() { return this.s("SELECT code FROM games WHERE phase = 'turn_running'").all().map((r) => r.code); }
  purgeOlderThan(ts) {
    const r = this.s('DELETE FROM games WHERE updated_at < ?').run(ts);
    this.s('DELETE FROM events WHERE game_code NOT IN (SELECT code FROM games)').run();
    return r.changes;
  }
}
