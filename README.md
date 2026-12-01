# Time's Up – Urbanisme & Territoires

Jeu pédagogique multi-appareils (Journée Premier Emploi) : 2 équipes, 1 téléphone par équipe, un organisateur sur ordinateur, un écran TV/vidéoprojecteur.
40 cartes officielles (`data/cards.json`), 3 manches (description libre · un seul mot · mime), tours de 45 s (réglable).

**Architecture (v3)** : site statique (`public/`) hébergé sur **GitHub Pages** + base et règles du jeu sur **Supabase** (PostgreSQL, fonctions SQL `tu_*`). Aucun serveur à gérer.

> État : code et tests locaux prêts ; **non déployé** (aucun accès à vos comptes). Suivez [`DEPLOIEMENT_SUPABASE.md`](DEPLOIEMENT_SUPABASE.md).

## Trois interfaces synchronisées
| Interface | Adresse | Rôle |
|---|---|---|
| Organisateur (ordinateur) | `#/creer` puis `#/organisateur/CODE` | crée la partie, pilote, voit tout |
| Équipes (téléphones) | `#/j/CODE` | rejoindre, jouer ; la carte n'est visible que de l'équipe qui joue |
| TV / vidéoprojecteur | `#/tv/CODE` | scores, chrono, règles, débrief ; **ne reçoit jamais** le terme à deviner |

Rejoindre = lien + code (QR code facultatif). Reconnexion automatique (jeton mémorisé dans le navigateur). Rafraîchissement par interrogation ~1 s.

## Fichiers
- `supabase/01_schema.sql` (tables privées, moteur, API `tu_*`) · `supabase/02_cartes.sql` et `supabase/setup.sql` (générés : `npm run build:supabase`) · `supabase/tests/`
- `public/` (3 interfaces, sans build ; `config.js` = URL + clé publique Supabase ; `meta.json` généré)
- `data/cards.json` (cartes officielles, jamais modifiées) · `server/` + `config.js` : implémentation Node/SQLite **de référence du moteur** (testée par `npm test`), **non déployée** et non reliée au site actuel
- `tests/` (unitaires, API, sécurité, QR, E2E navigateur) · `.github/workflows/` (tests, Pages, réveil Supabase)
- `docs/` : ARCHITECTURE, GUIDE_ORGANISATEUR, TESTS_ET_LIMITES, CARTES_A_VALIDER

## Tests (locaux)
```bash
npm test               # unitaires + référence moteur + QR (57)
npm run test:sql       # 45 tests SQL sur PostgreSQL 16 local (rôle anon émulé)
npm run e2e:install && npm run test:e2e   # parcours complet Chromium, API émulée devant PostgreSQL local (76)
```
Ces tests n'ont **pas** été exécutés contre un vrai Supabase : voir [`docs/TESTS_ET_LIMITES.md`](docs/TESTS_ET_LIMITES.md).

## Règles
- Chaque manche reprend les 40 cartes mélangées ; **TROUVÉ** = +1 point ; **PASSER** = la carte repart en fin de pioche ; une carte ne peut pas être trouvée deux fois dans une manche.
- Le chrono est contrôlé par l'horloge de la base de données ; un tour expiré est clos à la lecture suivante.
