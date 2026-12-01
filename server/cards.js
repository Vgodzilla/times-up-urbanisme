// Chargement et validation du fichier de cartes (data/cards.json).
import fs from 'node:fs';

export const DIFFICULTIES = {
  facile: { label: 'Facile', rank: 1 },
  intermediaire: { label: 'Intermédiaire', rank: 2 },
  expert: { label: 'Expert', rank: 3 },
};

export function loadCards(file, { expected = 40 } = {}) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const families = raw.families || [];
  const famById = new Map(families.map((f) => [f.id, f]));
  const errors = [];
  const seenIds = new Set();
  const seenTerms = new Set();

  const cards = (raw.cards || []).map((c, i) => {
    for (const k of ['id', 'term', 'family', 'difficulty', 'definition', 'example', 'job']) {
      if (typeof c[k] !== 'string' || !c[k].trim()) errors.push(`carte #${i + 1} : champ « ${k} » manquant`);
    }
    if (seenIds.has(c.id)) errors.push(`identifiant en double : ${c.id}`);
    if (seenTerms.has(c.term)) errors.push(`terme en double : ${c.term}`);
    seenIds.add(c.id);
    seenTerms.add(c.term);
    if (!famById.has(c.family)) errors.push(`${c.id} : famille inconnue (${c.family})`);
    if (!DIFFICULTIES[c.difficulty]) errors.push(`${c.id} : difficulté inconnue (${c.difficulty})`);
    const fam = famById.get(c.family);
    return {
      id: c.id,
      term: c.term,
      familyId: c.family,
      family: fam ? fam.label : '',
      familyIcon: fam ? fam.icon : '',
      difficulty: c.difficulty,
      difficultyLabel: DIFFICULTIES[c.difficulty]?.label || '',
      definition: c.definition,
      example: c.example,
      job: c.job,
      order: i,
    };
  });

  if (expected && cards.length !== expected) errors.push(`${cards.length} cartes trouvées, ${expected} attendues`);
  if (errors.length) throw new Error('cards.json invalide :\n - ' + errors.join('\n - '));
  return { families, cards, byId: new Map(cards.map((c) => [c.id, c])) };
}
