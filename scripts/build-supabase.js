// Génère supabase/02_cartes.sql (cartes officielles, depuis data/cards.json) et supabase/setup.sql (01 + 02 en un seul fichier à coller).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCards, DIFFICULTIES } from '../server/cards.js';
import { ROUNDS, COMMON_RULES } from '../server/game/rounds.js';
import config from '../config.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { cards, families } = loadCards(path.join(root, 'data/cards.json'));
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const rank = { facile: 1, intermediaire: 2, expert: 3 };
const rows = cards.map((c) => `(${[c.id, c.order, c.term, c.familyId, c.family, c.familyIcon, c.difficulty, c.difficultyLabel].map(q).join(',')},${rank[c.difficulty]},${[c.definition, c.example, c.job].map(q).join(',')})`);
const seed = `-- Généré par scripts/build-supabase.js à partir de data/cards.json — ne pas modifier à la main.
insert into tu.cards (id, ord, term, family_id, family, family_icon, difficulty, difficulty_label, difficulty_rank, definition, example, job) values
${rows.join(',\n')}
on conflict (id) do update set ord=excluded.ord, term=excluded.term, family_id=excluded.family_id, family=excluded.family, family_icon=excluded.family_icon,
  difficulty=excluded.difficulty, difficulty_label=excluded.difficulty_label, difficulty_rank=excluded.difficulty_rank, definition=excluded.definition, example=excluded.example, job=excluded.job;
`;
fs.writeFileSync(path.join(root, 'supabase/02_cartes.sql'), seed);
fs.writeFileSync(path.join(root, 'supabase/setup.sql'), fs.readFileSync(path.join(root, 'supabase/01_schema.sql'), 'utf8') + '\n' + seed);
console.log(cards.length + ' cartes -> supabase/02_cartes.sql, supabase/setup.sql');

// Métadonnées statiques servies par le site (équivalent de l'ancien /api/meta)
const meta = { ok: true, rounds: ROUNDS, commonRules: COMMON_RULES, families,
  difficulties: Object.entries(DIFFICULTIES).map(([id, d]) => ({ id, label: d.label, rank: d.rank })),
  defaults: { turnSeconds: config.game.turnSeconds, turnsPerRound: config.game.turnsPerRound, agendaMinutes: config.game.agendaMinutes },
  limits: config.game.limits, requiresPassword: true, cardCount: cards.length };
fs.writeFileSync(path.join(root, 'public/meta.json'), JSON.stringify(meta, null, 1));
console.log('public/meta.json');
