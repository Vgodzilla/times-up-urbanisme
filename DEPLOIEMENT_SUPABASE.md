# Mise en ligne : site sur GitHub Pages, données sur Supabase

> **Statut honnête** : à la date de rédaction, rien de ceci n'a été exécuté sur vos comptes (je n'y ai pas accès). Le SQL et le site ont été testés **en local** (PostgreSQL 16 + émulateur de l'API, voir `docs/TESTS_ET_LIMITES.md`), **jamais sur un vrai projet Supabase ni sur GitHub Pages**. Le site n'est donc **pas en ligne** tant que vous n'avez pas suivi ces étapes, et la répétition de l'étape 5 est indispensable.

## Principe
- **GitHub Pages** héberge uniquement les fichiers statiques de `public/` (aucun serveur).
- **Supabase** (PostgreSQL) stocke les parties et exécute **toutes les règles** du jeu dans des fonctions SQL (`tu_*`). Le navigateur n'a aucun accès direct aux tables ; la carte à deviner n'est renvoyée qu'au téléphone de l'équipe qui joue.
- La clé « anon / publishable » placée dans le site est **publique par conception** : la sécurité repose sur les droits SQL (tables privées, fonctions seules appelables), pas sur le secret de cette clé. **Ne mettez jamais la clé `service_role` dans le site ou dans GitHub.**

## 1. Créer le projet Supabase (plan gratuit)
1. https://supabase.com → *New project* (région proche, ex. Paris/Frankfurt). Choisissez et conservez le mot de passe de base de données (il ne sert pas au site).
2. Menu **SQL Editor** → *New query* → collez **tout** le contenu de `supabase/setup.sql` → **Run**. Aucune erreur ne doit s'afficher (le script peut être rejoué sans perte).
3. Dans une nouvelle requête, définissez **votre mot de passe organisateur** (8 caractères minimum) :
   ```sql
   select tu.set_password('VotreMotDePasseOrganisateur');
   ```
   (Il est stocké chiffré/salé ; il n'apparaît dans aucun fichier du dépôt.)
4. Vérification : `select public.tu_health();` doit renvoyer `{"ok": true, "cards": 40, "passwordSet": true, ...}`.
5. **Settings → API** (ou *Connect*) : relevez l'**URL du projet** et la clé **anon** (ou **publishable**). Vérifiez que l'API de données expose bien le schéma `public` (réglage par défaut).

## 2. Dépôt GitHub public + Pages
```bash
git init && git add . && git commit -m "Time's Up Urbanisme & Territoires"
git branch -M main
git remote add origin https://github.com/<vous>/<depot>.git
git push -u origin main
```
Sur GitHub : **Settings → Pages → Source : GitHub Actions**. Puis **Settings → Secrets and variables → Actions → onglet *Variables*** : créez
`SUPABASE_URL` (URL du projet) et `SUPABASE_ANON_KEY` (clé anon/publishable). Lancez ensuite l'action **« Déploiement GitHub Pages »** (*Actions → Run workflow*).
L'adresse sera `https://<vous>.github.io/<depot>/`.

## 3. Garder le projet éveillé (important)
Un projet Supabase gratuit est **mis en pause après ~7 jours sans activité**, et la reprise peut prendre quelques minutes. Le workflow `keepalive.yml` appelle `tu_health` tous les 2 jours (variables ci-dessus requises) ; **GitHub désactive les workflows planifiés après 60 jours sans activité du dépôt** : réactivez-le dans l'onglet Actions si besoin. **Dans tous les cas : ouvrez le site la veille** (et le matin) de la JPE ; si Supabase affiche « Paused », cliquez *Restore project* et attendez qu'il soit actif.

## 4. Utilisation
Le lien équipes a la forme `https://<vous>.github.io/<depot>/#/j/CODE` et la TV `…/#/tv/CODE` (le « # » est normal : il évite toute configuration serveur). Voir `docs/GUIDE_ORGANISATEUR.md`.

## 5. Répétition obligatoire avant la JPE (30 min, la veille)
- [ ] La page d'accueil s'ouvre depuis un téléphone en 4G **et** depuis le Wi-Fi de la salle (un pare-feu d'entreprise peut bloquer `*.supabase.co` ou `github.io`).
- [ ] Créer une partie avec votre mot de passe ; 2 vrais téléphones rejoignent ; TV sur le vidéoprojecteur.
- [ ] Jouer un tour complet ; vérifier que la TV n'affiche **jamais** le terme ; laisser expirer un tour ; couper puis rétablir le Wi-Fi d'un téléphone.
- [ ] Noter la latence : les écrans se rafraîchissent environ **chaque seconde** (pas de connexion permanente).

## Maintenance
- Mettre à jour le moteur : modifier `supabase/01_schema.sql`, `npm run build:supabase`, recoller `supabase/setup.sql` dans l'éditeur SQL (rejouable ; les parties existantes sont conservées).
- Changer le mot de passe : relancer `select tu.set_password('…');`.
- Purger les vieilles parties : `select tu.purge(60);` (supprime celles inactives depuis 60 jours).
- Sauvegarde : Supabase (plan gratuit) ne propose pas de sauvegardes téléchargeables automatiques ; les parties étant éphémères, rien d'essentiel n'est à sauvegarder (les cartes sont dans `data/cards.json`).
- Ne pas déployer ni rejouer le SQL **pendant** une partie.
