import { toCents } from "@kessel/shared";

// grid-match.ts : règle pure « hors grille » (D-07), partagée par le serveur, le MCP et l'évaluation live.
//
// Une ligne est « dans la grille » quand sa description normalisée contient le nom normalisé d'un
// article de la grille ET que son prix unitaire égale, au centime, le prix de cet article. Toute autre
// ligne est marquée `needsReview`. Sans I/O ni journal : les textes comparés peuvent être confidentiels.

// Minuscules, accents retirés, espaces compactés.
export function normalizeForGridMatch(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

interface GridEntry {
  name: string;
  cents: number;
}

// Un article sans nom (il correspondrait à toute description) ou au prix illisible est écarté.
function toGridEntries(pricing: { name: string; unitPrice: string }[]): GridEntry[] {
  const entries: GridEntry[] = [];
  for (const item of pricing) {
    const name = normalizeForGridMatch(item.name);
    if (name === "") continue;
    try {
      entries.push({ name, cents: toCents(item.unitPrice) });
    } catch {
      continue;
    }
  }
  return entries;
}

export function flagOffGridLines<T extends { description: string; unitPrice: number }>(
  lines: T[],
  pricing: { name: string; unitPrice: string }[],
): (T & { needsReview: boolean })[] {
  const grid = toGridEntries(pricing);
  return lines.map((line) => {
    const description = normalizeForGridMatch(line.description);
    const lineCents = toCents(line.unitPrice);
    const inGrid = grid.some((entry) => description.includes(entry.name) && entry.cents === lineCents);
    return { ...line, needsReview: !inGrid };
  });
}
