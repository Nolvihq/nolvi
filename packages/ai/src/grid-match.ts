// grid-match.ts : squelette (RED) — remplacé par l'implémentation au commit suivant.
export function normalizeForGridMatch(s: string): string {
  return s;
}

export function flagOffGridLines<T extends { description: string; unitPrice: number }>(
  lines: T[],
  _pricing: { name: string; unitPrice: string }[],
): (T & { needsReview: boolean })[] {
  return lines.map((line) => ({ ...line, needsReview: false }));
}
