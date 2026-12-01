// Configuration centrale. Chaque valeur peut être surchargée par une variable d'environnement.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const int = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

export default {
  root,
  version: '2.0.0',
  port: int(env.PORT, 3000),
  host: env.HOST || '0.0.0.0',
  dbPath: env.DB_PATH || path.join(root, 'data', 'timesup.sqlite'),
  cardsFile: path.join(root, 'data', 'cards.json'),
  publicDir: path.join(root, 'public'),
  // Si défini, le mot de passe est exigé pour créer une partie ou reprendre la main sur une partie.
  organizerPassword: env.ORGANIZER_PASSWORD || '',
  // En production (NODE_ENV=production) le mot de passe est OBLIGATOIRE : le serveur refuse de démarrer sans lui.
  isProduction: env.NODE_ENV === 'production',
  trustProxy: env.TRUST_PROXY === '1',
  trustProxyHops: int(env.TRUST_PROXY_HOPS, 1),
  allowNoPassword: env.ALLOW_NO_PASSWORD === '1',   // échappatoire explicite (déconseillée)
  minPasswordLength: 8,
  // Sauvegardes automatiques de la base (copie cohérente via VACUUM INTO)
  backupDir: env.BACKUP_DIR || '',                   // défaut : <dossier de la base>/backups
  backupEveryMinutes: int(env.BACKUP_EVERY_MINUTES, 10),
  backupKeep: int(env.BACKUP_KEEP, 24),
  maxTvPerGame: int(env.MAX_TV_PER_GAME, 20),
  // Les parties plus anciennes que ce nombre de jours sont supprimées au démarrage.
  purgeAfterDays: int(env.PURGE_AFTER_DAYS, 60),
  logLevel: env.LOG_LEVEL || 'info',

  // Paramètres de jeu par défaut (modifiables par l'organisateur avant le début de la partie).
  game: {
    teams: 2,
    rounds: 3,
    turnSeconds: 45,
    turnsPerRound: [10, 8, 8],
    // Trame de l'animation (30 minutes) – affichée dans l'interface organisateur.
    agendaMinutes: { accueil: 3, manche1: 8, manche2: 6, manche3: 6, debrief: 7 },
    limits: { turnSecondsMin: 5, turnSecondsMax: 300, turnsMin: 1, turnsMax: 40 },
  },

  // Anti-abus : nombre d'ÉCHECS tolérés par minute et par adresse IP (join = codes inconnus, login = mauvais mots de passe),
  // et de créations de parties par minute (create). Les requêtes réussies ne sont jamais limitées.
  rateLimit: {
    join: int(env.RATE_JOIN, 40),
    create: int(env.RATE_CREATE, 20),
    login: int(env.RATE_LOGIN, 10),
  },
};
