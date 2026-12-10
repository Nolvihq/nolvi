import type { InvoiceDetailDto, InvoiceListItemDto } from "@nolvi/shared";

// Définition unique de ce qu'un client externe peut lire sur une facture : les outils MCP (list_invoices, get_invoice)
// et l'API REST publique (/api/v1/invoices) importent ces filtres, ils ne peuvent donc pas diverger.

// D-13 : le statut de transmission à la PA n'est pas exposé aux assistants ni aux clés API, la surface reste figée.
export function withoutTransmission(item: InvoiceListItemDto): Omit<InvoiceListItemDto, "transmission"> {
  const copy = { ...item };
  delete copy.transmission;
  return copy;
}

// 07-06 : les drapeaux de pré-validation et de routage public sont faits pour le web ; la surface publique reste figée.
// v1.4 P2 (D-21) : le plan et le statut de remboursement sont réservés à l'interface, jamais lus par un assistant.
export const PUBLIC_HIDDEN_DETAIL_FIELDS = [
  "transmissionRulesApply",
  "dueDateRequired",
  "publicRoutingMode",
  "refundPlan",
  "creditNoteRefund",
] as const;
const HIDDEN_DETAIL_FIELD_SET: ReadonlySet<string> = new Set(PUBLIC_HIDDEN_DETAIL_FIELDS);

export function withoutTransmissionFlags(
  detail: InvoiceDetailDto,
): Omit<InvoiceDetailDto, (typeof PUBLIC_HIDDEN_DETAIL_FIELDS)[number]> {
  return Object.fromEntries(Object.entries(detail).filter(([key]) => !HIDDEN_DETAIL_FIELD_SET.has(key))) as Omit<
    InvoiceDetailDto,
    (typeof PUBLIC_HIDDEN_DETAIL_FIELDS)[number]
  >;
}
