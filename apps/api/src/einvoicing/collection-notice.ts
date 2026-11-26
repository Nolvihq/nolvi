import type { PaCollectionAmount } from "@kessel/einvoicing";
import { isVatOnDebitsApplicable, parisToday, type InvoiceDto } from "@kessel/shared";
import Decimal from "decimal.js";

// Décision pure du statut « Encaissée » (212) d'une facture payée : la facture doit-elle être déclarée à la PA et
// pour quels montants. Elle ne lit que les champs figés d'une facture émise, ne touche jamais la base et ne lève
// jamais d'exception : tout cas non poussable renvoie { due: false, reason } (D-02). Sources : DGFiP v3.2
// section 2.3.2, note 119 et règle G7.45 (un montant TTC encaissé par taux de TVA, D-03).

export type CollectionNotDueReason =
  | "NOT_AN_INVOICE"
  | "NOT_PAID"
  | "ZERO_AMOUNT"
  | "GOODS"
  | "VAT_ON_DEBITS"
  | "REVERSE_CHARGE"
  | "NEGATIVE_RATE_SPLIT"
  | "SPLIT_MISMATCH";

export type CollectionNoticeDecision =
  | { due: false; reason: CollectionNotDueReason }
  | { due: true; paidOn: string; amounts: PaCollectionAmount[] };

// Code d'échec d'une notice dont la ventilation par taux est négative : l'owner ne peut pas la renvoyer telle quelle.
export const NEGATIVE_RATE_SPLIT_CODE = "NEGATIVE_RATE_SPLIT" satisfies CollectionNotDueReason;

type NotDue = { due: false; reason: CollectionNotDueReason };

const DECIMAL_STRING = /^-?\d+(\.\d+)?$/;

function notDue(reason: CollectionNotDueReason): NotDue {
  return { due: false, reason };
}

// Les instantanés figés viennent de JSON : aucune valeur n'est supposée bien formée, Decimal lèverait sinon.
function toDecimal(value: unknown): Decimal | null {
  return typeof value === "string" && DECIMAL_STRING.test(value) ? new Decimal(value) : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function parsePaidAt(paidAt: string | null): Date | null {
  if (paidAt === null) return null;
  const date = new Date(paidAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Filtre D-02, resserré sur le texte DGFiP v3.2 2.3.2 : l'ordre des tests est celui de la matrice du plan.
function excludedReason(dto: InvoiceDto, ttc: Decimal | null): CollectionNotDueReason | null {
  if (dto.docType !== "INVOICE") return "NOT_AN_INVOICE";
  if (parsePaidAt(dto.paidAt) === null) return "NOT_PAID";
  if (ttc === null || ttc.lte(0)) return "ZERO_AMOUNT";
  if (dto.vatSnapshot?.regime === "INTRACOM") return "REVERSE_CHARGE";
  if (dto.operationCategory === "GOODS") return "GOODS";
  // Facture d'acompte 386 : la TVA est exigible à l'encaissement, l'option sur les débits ne la concerne pas.
  if (dto.depositPaymentId !== null) return null;
  const seller = asRecord(dto.sellerSnapshot);
  const onDebits = isVatOnDebitsApplicable({
    vatOnDebits: seller.vatOnDebits === true,
    vatRegime: typeof seller.vatRegime === "string" ? seller.vatRegime : null,
    operationCategory: dto.operationCategory,
  });
  // Hypothèse A2 : MIXED (hors option), FRANCHISE et catégorie nulle (facture d'avant la v1.3) sont dus, car un
  // statut obligatoire manquant coûte plus cher qu'un statut en trop. À faire confirmer par le comptable.
  return onDebits ? "VAT_ON_DEBITS" : null;
}

// TTC encaissé par taux (G7.45). Hors régime NORMAL (franchise), l'unique entrée est au taux 0.
function splitByRate(dto: InvoiceDto, ttc: Decimal): PaCollectionAmount[] | NotDue {
  const snapshot = dto.vatSnapshot;
  if (snapshot?.regime === "FRANCHISE") return [{ vatRatePercent: "0", amount: ttc.toFixed(2) }];
  if (snapshot?.regime !== "NORMAL" || !Array.isArray(snapshot.tva)) return notDue("SPLIT_MISMATCH");

  const amounts: PaCollectionAmount[] = [];
  for (const group of snapshot.tva) {
    const base = toDecimal(group?.base);
    const vat = toDecimal(group?.amount);
    if (base === null || vat === null || typeof group.rate !== "number" || !Number.isFinite(group.rate)) {
      return notDue("SPLIT_MISMATCH");
    }
    const amount = base.plus(vat);
    if (amount.isNegative()) return notDue("NEGATIVE_RATE_SPLIT");
    if (!amount.isZero()) amounts.push({ vatRatePercent: new Decimal(group.rate).toString(), amount: amount.toFixed(2) });
  }
  const sum = amounts.reduce((acc, a) => acc.plus(a.amount), new Decimal(0));
  return sum.equals(ttc) ? amounts : notDue("SPLIT_MISMATCH");
}

export function buildCollectionNotice(dto: InvoiceDto): CollectionNoticeDecision {
  const ttc = toDecimal(dto.ttcTotal);
  const reason = excludedReason(dto, ttc);
  const paidAt = parsePaidAt(dto.paidAt);
  if (reason !== null) return notDue(reason);
  if (ttc === null || paidAt === null) return notDue("ZERO_AMOUNT");

  const split = splitByRate(dto, ttc);
  if (!Array.isArray(split)) return split;
  return { due: true, paidOn: parisToday(paidAt), amounts: split };
}
