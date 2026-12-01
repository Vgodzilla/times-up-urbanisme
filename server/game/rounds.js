// Règles des trois manches, affichées avant le lancement de chacune.
export const ROUNDS = [
  {
    number: 1, key: 'description', title: 'Description libre', icon: 'speech',
    tagline: 'Décrivez le terme avec des phrases et des explications.',
    allowed: ['Faites autant de phrases que vous voulez.', 'Expliquez, décrivez, donnez le contexte : tout est permis, sauf ce qui est interdit ci-dessous.'],
    forbidden: ['Prononcer le mot recherché.', 'Prononcer une partie du mot.', 'Épeler le mot.', 'Donner directement sa traduction.'],
  },
  {
    number: 2, key: 'un-mot', title: 'Un seul mot', icon: 'one',
    tagline: 'Vous disposez d\'un seul mot-indice par terme.',
    allowed: ['Un seul mot-indice pour faire deviner le terme.', 'Les mêmes 40 termes qu\'à la manche précédente : servez-vous de ce que vous avez retenu !'],
    forbidden: ['Donner plusieurs mots.', 'Faire une phrase.', 'Utiliser des gestes explicatifs.'],
  },
  {
    number: 3, key: 'mime', title: 'Mime', icon: 'mime',
    tagline: 'Faites deviner le terme uniquement avec des gestes.',
    allowed: ['Gestes, postures et mimiques uniquement.', 'Les mêmes 40 termes encore une fois : à vous de les mimer !'],
    forbidden: ['Parler.', 'Produire des sons.', 'Écrire dans l\'air.', 'Utiliser des objets pour écrire la réponse.'],
  },
];

export const COMMON_RULES = [
  'Une carte trouvée rapporte 1 point et sort de la pioche pour la manche.',
  'Une carte passée ne rapporte rien : elle repart en fin de pioche.',
  'Quand le temps est écoulé, la carte en cours reste en tête de pioche.',
];
