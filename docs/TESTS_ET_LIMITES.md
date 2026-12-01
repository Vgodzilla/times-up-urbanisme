# Tests réellement exécutés et limites connues

Relevé de la dernière exécution, dans l'environnement de développement (Linux, Node 22, PostgreSQL 16.15, Chromium 158, Playwright 1.63).
Rien n'est annoncé comme réussi sans avoir été exécuté. **Aucun de ces tests n'a tourné contre un vrai projet Supabase ni sur GitHub Pages.**

## Exécutés et réussis
| Suite | Commande | Résultat |
|---|---|---|
| Référence du moteur Node, cartes, API/sécurité de la version Node, QR (OpenCV) | `npm test` | **57 / 57** |
| **Moteur SQL** sur PostgreSQL 16 local, rôle `anon` émulé : règles, expiration réelle du tour, confidentialité (carte, TV), droits directs refusés, blocage après échecs | `npm run test:sql` | **45 / 45** |
| **Parcours complet navigateur** (Chromium) : site statique + **émulateur local** de l'API (`tests/supabase_shim.js`, appels SQL réels via `psql` en rôle `anon`) | `npm run test:e2e` | **76 / 76** |

Le parcours E2E reprend le scénario de la v2 : 4 profils d'appareils émulés (Pixel 7, iPhone 14, iPad, TV 16:9) + intrus ; boutons +/− min/max ; carte visible uniquement chez l'équipe active ; PASSER/TROUVÉ ; double validation refusée ; pause ; coupure réseau ; **API rendue injoignable puis rétablie** (état conservé dans la base) ; expiration réelle du chrono ; manches 1-3 ; scores identiques partout ; résultats et débrief sur la TV ; QR relu par OpenCV ; aucune erreur JavaScript, aucun débordement ; contrastes et zones tactiles.

**Ce que l'émulateur ne prouve pas** : il remplace PostgREST/Supabase. Il ne reproduit ni la passerelle Supabase (clés, CORS, en-têtes `x-forwarded-for`), ni la latence réseau, ni les quotas du plan gratuit, ni les fonctionnalités de sécurité propres à Supabase (le test « anon ne peut pas lire les tables » est fait avec un rôle PostgreSQL ordinaire).

## Non exécuté — à faire (aucune émulation n'est présentée comme un test réel)
- **Création du projet Supabase, exécution de `setup.sql`, appel réel des fonctions depuis `github.io`** (CORS, clé publishable/anon, schéma `public` exposé). *Le site n'est pas en ligne.* Les 3 workflows GitHub (`ci.yml`, `pages.yml`, `keepalive.yml`) sont écrits mais **jamais exécutés**.
- **Firefox et Safari/WebKit** : parcours non exécuté (matrice prévue dans `ci.yml`, non lancée).
- **Vrais appareils** (iPhone, Android, TV, vidéoprojecteur) et **réseau de la salle** (un pare-feu peut bloquer `supabase.co` ou `github.io`) : répétition à faire (`DEPLOIEMENT_SUPABASE.md` §5).
- **Test de charge** et **latence réelle** vers Supabase : non mesurés (~1 requête/s/appareil attendue).
- **Wake Lock** et **plein écran** réels : non validés.
- **Reprise après mise en pause du projet gratuit** : non testée.

## Limites de conception
- **Plan gratuit Supabase : pause après ~7 jours d'inactivité**, reprise manuelle possible en quelques minutes. Atténuation : workflow de réveil + ouverture du site la veille et le matin. Un workflow planifié GitHub est lui-même désactivé après 60 jours sans activité du dépôt. **Ce risque ne peut pas être supprimé sur l'offre gratuite** ; seul un plan payant (Pro) l'évite.
- Rafraîchissement par interrogation : ≈ 1 s de latence ; les compteurs de présence (équipe connectée) utilisent un seuil de 6 s.
- Un tour expiré est clos à la prochaine lecture (≤ 1-2 s après 0 s) : les écrans affichent 00:00 puis passent à l'état suivant.
- Le code de partie est affiché sur la TV : toute personne la voyant peut le lire, sans pouvoir prendre une place occupée ni piloter.
- L'organisateur doit créer ses parties avec le mot de passe défini dans Supabase ; il n'y a pas de sauvegarde téléchargeable (parties éphémères).
- Le code organisé dans `server/` (Node/SQLite) n'est plus déployé : il sert de référence testée du moteur ; les deux implémentations doivent rester alignées (les tests SQL reprennent les mêmes règles mais ne les comparent pas automatiquement).

## Points d'attention hérités
- La présentation **« Littopia Express » n'a pas été reçue** : charte appliquée d'après la description (blanc, marine, bleu pastel, rose doux `#F6CFD8`/`#8F2F50`, vert sauge très pâle).
- Cartes : voir `docs/CARTES_A_VALIDER.md` (points signalés, aucune carte modifiée).
