# Guide de l'organisateur – Journée Premier Emploi

Durée d'une partie : **environ 30 minutes** (accueil 3 min · manche 1 : 8 min · manche 2 : 6 min · manche 3 : 6 min · débrief 7 min).
Matériel : **un ordinateur** (vous), **un téléphone par équipe**, **un écran ou vidéoprojecteur** (facultatif mais recommandé).
Aucune installation : tout se passe dans le navigateur.

## Avant la séance (la veille, 5 minutes)
1. Ouvrez l'adresse du jeu, créez une partie de test, rejoignez-la avec un téléphone, jouez un tour. Inutile de la supprimer : les parties anciennes sont purgées automatiquement.
2. Notez le **mot de passe organisateur** et **vérifiez que Supabase n'est pas en pause** (voir `DEPLOIEMENT_SUPABASE.md` §3) : ouvrez le site, créez une partie.
3. Ouvrez l'adresse TV (`…/#/tv`) sur l'ordinateur relié au vidéoprojecteur pour vérifier l'affichage 16:9 (touche **F** = plein écran).

## Déroulé le jour J
1. **Créer** : sur votre ordinateur, ouvrez le site → **Créer une partie** → mot de passe → réglages si besoin (durée du tour, nombre de tours par manche, avec les boutons **+ / −**) → **Créer la partie**.
2. **Partager** : l'écran affiche le **code** (5 caractères), le **lien équipes** (à envoyer ou dicter) et un **QR code facultatif**. Ouvrez le **lien TV** sur l'écran de la salle (bouton « Ouvrir l'écran TV ») puis **F** pour le plein écran. La TV affiche elle-même code, lien et QR pour la salle.
3. **Les équipes rejoignent** : chaque équipe ouvre le lien sur son téléphone, saisit le code, choisit **Équipe 1** ou **Équipe 2**. Le panneau « Appareils connectés » vous montre qui est connecté (pastille verte). Une équipe qui change de téléphone : bouton **Libérer** à côté de son nom, puis elle se reconnecte.
4. **Démarrer la partie** → la TV et les téléphones affichent les **règles de la manche 1**. Lisez-les à voix haute, puis **Lancer la manche**.
5. **Un tour** : l'équipe qui joue touche **Démarrer mon tour** sur son téléphone. Le téléphone affiche **la carte secrète**, le chronomètre et deux boutons : **TROUVÉ** (bleu marine, +1 point) et **PASSER** (rose, la carte repart en fin de pioche). L'autre équipe et la TV ne voient **jamais** le terme. À 0 s le tour est clos côté base de données (les écrans se mettent à jour en ~1 s). Vous pouvez à tout moment : **Pause / Reprendre**, **Terminer le tour**, **Terminer la partie**, consulter la **carte en tête de pioche** (bouton « Afficher » du panneau « Tour en cours » ; masquée par défaut car votre écran peut être vu) en cas de litige.
6. **Entre les tours** : la TV affiche l'équipe suivante et les cartes trouvées au tour précédent. **Fin de manche** : **Passer à la manche 2 / 3** (les 40 cartes sont remélangées, une même carte peut revenir dans chaque manche).
7. **Résultats** : après la manche 3, **Voir les résultats finaux** : vainqueur, scores, détail par manche (sur TV et téléphones).
8. **Débrief collectif (≈ 7 min)** : choisissez les termes à commenter (« Tous les termes découverts », ou une sélection), puis **Afficher sur la TV** : définition, exemple concret et métier associé s'affichent en grand ; **Précédent / Suivant** pour naviguer ; **Masquer sur la TV** pour revenir aux résultats. Les téléphones affichent aussi le débrief.

## Si quelque chose ne va pas
| Situation | Quoi faire |
|---|---|
| Un téléphone affiche « Connexion perdue » | Rien : il se reconnecte seul dès que le réseau revient. Vous voyez sa pastille passer au rouge puis au vert. |
| Un téléphone s'est éteint / a rechargé la page | Il revient sur la même partie, avec son équipe, sans ressaisir de code. |
| Une équipe veut changer de téléphone | **Libérer** sa place, puis elle se reconnecte avec le nouveau téléphone. |
| L'écran TV s'est fermé | Rouvrir `…/#/tv/CODE` (ou `…/#/tv`, le code est mémorisé). Il reprend l'état de la partie. |
| Un tour s'est mal passé | Pause, puis « Terminer le tour » ; la carte en cours reste en tête de pioche, aucun point n'est perdu. |
| « Connexion perdue » sur tous les écrans | Supabase est peut-être en pause ou le réseau de la salle bloque `supabase.co` : testez en 4G ; la partie est conservée dans la base. |
| Incident grave | Plan B : créer une nouvelle partie (30 min), ou lancer le jeu en local (voir README) avec un hotspot Wi-Fi. |
| Une carte est mal comprise | Notez-la et reportez-la dans `docs/CARTES_A_VALIDER.md`. |

## Bonnes pratiques
- Un seul organisateur par partie ; gardez le même navigateur (il mémorise votre accès). Depuis un autre navigateur, le mot de passe est redemandé.
- Ne rafraîchissez pas l'écran TV sans raison, mais sachez que c'est sans risque.
- **Ne mettez pas à jour le site pendant une séance.**
- Écrans de salle : privilégiez une TV 16:9 en HDMI plein écran (F) ; lisible à ~10 m.
