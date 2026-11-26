import type { PaCollectionAmount } from "@kessel/einvoicing";
import { parisToday, type InvoiceDto } from "@kessel/shared";
import Decimal from "decimal.js";

// Décision pure du statut « Encaissée » (212) d'une facture payée : la facture doit-elle être déclarée à la PA et
// pour quels montants. Elle ne lit que les champs figés d'une facture émise, ne touche jamais la base et ne lève
// jamais d'exception : tout cas non poussable renvoie { due: false, reason } (D-02). Sources : DGFiP v3.2
// section 2.3.2, note 119 et règle G7.45 (un montant TTC encaissé par taux de TVA, D-03).

export type CollectionNotDueReason = "NOT_AN_INVOICE" | "NOT_PAID" | "ZERO_AMOUNT";

export type CollectionNoticeDecision =
  | { due: false; reason: CollectionNotDueReason }
  | { due: true; paidOn: string; amounts: PaCollectionAmount[] };

function splitByRate(dto: InvoiceDto): PaCollectionAmount[] {
  const groups = dto.vatSnapshot?.tva ?? [];
  return groups
    .map((g) => ({
      vatRatePercent: new Decimal(g.rate).toString(),
      amount: new Decimal(g.base).plus(g.amount).toFixed(2),
    }))
    .filter((a) => !new Decimal(a.amount).isZero());
}

export function buildCollectionNotice(dto: InvoiceDto): CollectionNoticeDecision {
  if (dto.paidAt === null) return { due: false, reason: "NOT_PAID" };
  return { due: true, paidOn: parisToday(new Date(dto.paidAt)), amounts: splitByRate(dto) };
}
