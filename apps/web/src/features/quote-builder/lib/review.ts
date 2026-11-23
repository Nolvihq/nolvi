// Marqueur « à vérifier » du constructeur de devis (D-07, UI-SPEC S6). Le web met en forme le marqueur
// renvoyé par l'API : il ne le calcule jamais et ne le pose jamais à vrai.

export function countLinesToReview(lines: { needsReview: boolean }[]): number {
  return lines.filter((line) => line.needsReview).length;
}

// Texte de la notice ambre au-dessus du tableau ; null quand aucune ligne n'est marquée.
export function reviewNoticeText(n: number): string | null {
  if (n <= 0) return null;
  if (n === 1) return "1 ligne à vérifier : prix proposé par un assistant, hors de votre grille tarifaire.";
  return `${n} lignes à vérifier : prix proposés par un assistant, hors de votre grille tarifaire.`;
}
