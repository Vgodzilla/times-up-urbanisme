# Architecture (v3) – site statique GitHub Pages + moteur SQL Supabase

```
 Smartphone équipe 1 ─┐                                  ┌───────────────────────────────────────────┐
 Smartphone équipe 2 ─┼─ HTTPS, interrogation ~1 s ─►    │ Supabase : API REST « RPC » (clé anon)     │
 Ordinateur organisat.┤   POST /rest/v1/rpc/tu_*         │   public.tu_*  (SECURITY DEFINER)          │
 Écran TV (public) ───┘                                  │        └► schéma privé « tu » (RLS, aucun droit │
   ▲ fichiers statiques                                  │            direct pour anon) : parties, tours,│
 GitHub Pages (public/)                                  │            cartes trouvées, événements        │
                                                         └───────────────────────────────────────────┘
```

## Choix et écarts
| Besoin | Choix | Pourquoi / limite |
|---|---|---|
| Hébergement du site | **GitHub Pages** (dépôt public, gratuit) | fichiers statiques seulement ; routage par `#` (pas de réécriture d'URL) |
| Données + règles | **Supabase / PostgreSQL**, fonctions PL/pgSQL | demandé par l'utilisateur ; règles appliquées côté base, pas dans le navigateur |
| Temps réel | **Interrogation (polling) ~1 s**, 4 s si l'onglet est masqué | Pas de serveur à connexion longue ; Supabase Realtime non utilisé (plus de pièces mobiles). Latence typique ≤ 1-2 s. |
| Minuteur | horodatages de la base (`clock_timestamp()`), horloge client recalée via `tu_time` | un tour expiré est clos à la **lecture suivante** (`tu.tick`), sans tâche de fond |
| Frontend | HTML/CSS/JS natifs, sans build | inchangé depuis la v2 |

## Sécurité (modèle)
- La clé anon est publique. Les tables (schéma `tu`) ont la RLS activée, **aucun droit** pour `anon`/`authenticated`, schéma non exposé ; seules les fonctions `public.tu_*` sont exécutables (`revoke … from public` puis `grant execute … to anon`). Testé en SQL : lecture directe refusée.
- Rôles par **jeton aléatoire** (organisateur, équipe 1, équipe 2) vérifiés dans chaque fonction. L'organisateur obtient son jeton via le **mot de passe** (haché bcrypt via `pgcrypto`, défini à la main dans l'éditeur SQL, jamais dans le dépôt).
- **Confidentialité** : la carte active n'est incluse que dans la vue de l'équipe dont c'est le tour, pendant `turn_running`. La vue TV est une **liste blanche** explicite (aucun terme actif, aucun jeton, aucun champ d'administration). Les cartes non encore trouvées n'apparaissent dans aucune vue, sauf l'aperçu optionnel de l'organisateur.
- Limitation par **échecs** (mauvais mot de passe, code inconnu, jeton invalide) par adresse IP (en-têtes `cf-connecting-ip`/`x-forwarded-for` fournis par la passerelle Supabase). Les succès ne sont jamais limités. ⚠ Comportement exact de ces en-têtes sur un vrai projet **non vérifié**.
- Les erreurs « métier » sont renvoyées dans une enveloppe `{ok:false,error:{code,message,status}}` (et non en exception) pour que journaux d'échec et fins de tour soient bien enregistrés.

## Moteur (supabase/01_schema.sql)
Phases : `lobby → round_intro → turn_ready → turn_running ⇄ paused → round_end → finished`. Chaque action verrouille la ligne de la partie (`FOR UPDATE`) : une seule exécution à la fois par partie (pas de double validation). Pioche commune = tableau de 40 identifiants ; la tête est la carte active ; `TROUVÉ` la retire et l'insère dans `tu.found` (unique par partie/manche/carte) ; `PASSER` la place en fin de pioche ; `seq` refuse les doubles clics (`stale_card`). Les règles reproduisent l'implémentation de référence `server/game/service.js` (testée séparément).

## Fichiers
```
supabase/01_schema.sql   schéma, moteur, API (rejouable)      supabase/02_cartes.sql, setup.sql   générés par scripts/build-supabase.js
supabase/tests/          tests SQL (PostgreSQL local)        public/                              site statique (config.js, meta.json générés/édités)
tests/                   unitaires, QR, e2e-supabase.js + supabase_shim.js (émulateur local)   server/ + config.js   moteur de référence Node (non déployé)
```
