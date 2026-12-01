# Cartes : points à faire valider (sans modification du fichier `data/cards.json`)

Les **40 cartes officielles n'ont pas été modifiées** (ni supprimées, ni reformulées). Ce document liste, **à part**, les
imprécisions ou choix discutables repérés à la relecture, **pour décision d'un professionnel de l'urbanisme / de l'équipe
pédagogique**. Relecture faite à partir de connaissances générales : **aucune carte n'a été vérifiée source par source**, sauf
indication contraire. Chaque point est classé : 🔴 à vérifier avant la JPE · 🟠 à trancher · ⚪ remarque mineure.

## 🔴 À vérifier avant la JPE

| Carte | Constat | Proposition |
|---|---|---|
| **C03 ZAN** (expert) | La définition reprend les échéances de la loi Climat et Résilience de 2021 (réduire de moitié la consommation d'espaces naturels, agricoles et forestiers d'ici 2031 ; « zéro artificialisation nette » en 2050). Le texte a été **assoupli par la loi du 20 juillet 2023** et le cadre fait l'objet de **nouvelles discussions législatives** (une recherche web rapide montre un cadre décrit comme « toujours mouvant » ; nous n'avons pas déterminé l'état exact du droit à la date de la JPE). | Faire confirmer la formulation par un spécialiste le jour de la validation ; si le cadre a changé, remplacer « d'ici 2050 / 2031 » par une formulation durable (« objectif de réduire fortement l'artificialisation des sols, avec une trajectoire par étapes »). |

## 🟠 À trancher

| Carte | Constat | Proposition |
|---|---|---|
| **C02 PLU** | Métier associé : « Instructeur du droit des sols ». Ce métier **applique** le PLU (instruction des permis) ; le métier qui l'**élabore** est plutôt « urbaniste en collectivité / chargé de planification ». Les élèves risquent d'associer PLU ↔ instructeur de façon trop étroite. | Garder si l'objectif est de faire découvrir ce métier moins connu ; sinon « Urbaniste (planification) ». |
| **C09 Artificialisation des sols** | Métier : « Géomaticien » (mesure de l'artificialisation par données géographiques). Pertinent mais restrictif ; le métier le plus évident est « chargé de mission environnement / urbaniste ». | À valider. |
| **C16 Logement social** | « jusqu'à 25 % » : la loi SRU fixe **20 % ou 25 %** selon la tension du marché du logement, pour les communes de plus de 3 500 habitants (1 500 en Île-de-France). La formulation est correcte mais incomplète. | « … impose à de nombreuses communes 20 ou 25 % de logements sociaux ». |
| **C12 Mobilité douce** | « n'utilisent pas de moteur thermique » + exemple « trottinette » : la trottinette électrique a un moteur. Le terme technique plus rigoureux est « mobilités actives » (marche, vélo). | « … marche, vélo, rollers, trottinette (non motorisée) ». |
| **C36 à C40** (cartes « métier ») | Le métier associé est **identique au terme** (« Urbaniste » → « Urbaniste (collectivité, agence…) »). Au débrief, la rubrique « métier associé » n'apporte rien pour ces cartes. | Remplacer par une précision de parcours (formation, employeurs) ou assumer la redondance. |
| **C26 Inondation / C28 Submersion marine** | La définition de C26 cite la « submersion marine » : en manche 1 (description libre), décrire l'une peut quasiment livrer l'autre. | Remarque de jeu : à connaître ; aucune modification nécessaire. |

## ⚪ Remarques mineures

- **C31 Concertation, C34 Réunion publique, C35 Démocratie participative, C33 Budget participatif** : champs lexicaux voisins ; à mime/mot unique, les confusions sont fréquentes (c'est aussi un intérêt pédagogique).
- **C20 Espace public** : « librement accessible » est la définition d'usage ; juridiquement, certains espaces ouverts au public sont privés.
- **C21 SIG** classé « expert » : sigle courant en géographie/aménagement, mais difficile à décrire pour des élèves qui ne l'ont jamais utilisé : niveau cohérent.
- **C13 Tramway**, **C11 Piste cyclable** : exemples locaux (Strasbourg/Bordeaux, rue de Rivoli) ; vous pouvez les remplacer par un exemple proche du public de la JPE.
- **Exemples datés** (à vérifier si vous les réutilisez à l'oral) : De Bonne – Grand Prix ÉcoQuartier 2009 (C01) ; Xynthia, février 2010 (C28) ; crue de la Seine, juin 2016 (C26) ; piste de la rue de Rivoli 2020 (C11) ; budget participatif de Paris depuis 2014 (C33). Ils sont conformes à nos connaissances mais non revérifiés ici.

## Cohérence d'ensemble

- 40 cartes, 8 familles de 5 cartes chacune, 3 niveaux de difficulté (facile / intermédiaire / expert) : structure vérifiée automatiquement (`server/cards.js`, tests unitaires).
- Équilibre des niveaux : beaucoup de cartes « intermédiaires » et peu de « expert » (C03, C15, C21, C30) ; pour des élèves de lycée, la manche 3 (mime) sur ces termes peut être très difficile : à tester en répétition.
