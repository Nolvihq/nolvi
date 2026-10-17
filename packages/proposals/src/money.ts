import Decimal from "decimal.js";
import { computeVatTotals } from "@kessel/shared";

// Money math (PROP-03). TOUT calcul monétaire passe par decimal.js — JAMAIS par l'arithmétique
// float JS (0.1 + 0.2 !== 0.3 en IEEE-754). Le calcul fait AUTORITÉ côté serveur (totaux non stockés,
// le client AFFICHE seulement). Entrées et sorties en string (Decimal->string au boundary, comme les
// montants Prisma) : le DTO renvoie quantity/unitPrice/lineTotal/grandTotal en string 2 décimales.

/** Total d'une ligne = quantity × unitPrice, en string à 2 décimales. */
export function lineTotal(quantity: string, unitPrice: string): string {
  return new Decimal(quantity).mul(new Decimal(unitPrice)).toFixed(2);
}

/**
 * Total HT du devis : MÊME règle que la facture (D-GAP-01/04), déléguée à computeVatTotals — jamais
 * dupliquée. NORMAL : Σ des bases par taux arrondies ; FRANCHISE / INTRACOM : arrondi de la somme exacte.
 * String à 2 décimales. Garantit « Total » == « Total HT » sur le devis, son PDF et l'acompte.
 */
export function grandTotal(
  lines: { quantity: string; unitPrice: string; vatRate: string | number }[],
  regime: "FRANCHISE" | "NORMAL" | "INTRACOM",
): string {
  return vatTotalsOf(lines, regime).ht;
}

/**
 * Total TTC du devis : base de l'acompte Stripe (WR-01 — services : TVA exigible à l'encaissement).
 * Même délégation que grandTotal (computeVatTotals), jamais recalculé ailleurs. FRANCHISE / INTRACOM : = HT.
 */
export function ttcTotal(
  lines: { quantity: string; unitPrice: string; vatRate: string | number }[],
  regime: "FRANCHISE" | "NORMAL" | "INTRACOM",
): string {
  return vatTotalsOf(lines, regime).ttc;
}

function vatTotalsOf(
  lines: { quantity: string; unitPrice: string; vatRate: string | number }[],
  regime: "FRANCHISE" | "NORMAL" | "INTRACOM",
) {
  return computeVatTotals(
    lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, vatRate: Number(l.vatRate) })),
    regime,
  );
}
