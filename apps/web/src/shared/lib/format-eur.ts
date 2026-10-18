// Formatage monétaire fr-FR partagé (phase 6). Les montants arrivent en chaînes décimales de l'API ;
// `Number()` ne sert qu'à l'AFFICHAGE (Intl), jamais à sommer ou comparer des montants.

export const EM_DASH = "—";
const MINUS_SIGN = "−"; // moins typographique (U+2212), pas le tiret-moins ASCII

const EUR_FORMAT = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

export function formatEur(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return EM_DASH;
  const n = typeof value === "number" ? value : Number(value);
  if (Number.isNaN(n)) return EM_DASH;
  return n < 0 ? `${MINUS_SIGN}${EUR_FORMAT.format(Math.abs(n))}` : EUR_FORMAT.format(n);
}
