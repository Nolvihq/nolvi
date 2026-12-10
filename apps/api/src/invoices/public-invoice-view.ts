import type { InvoiceDetailDto, InvoiceListItemDto } from "@nolvi/shared";

// Ce qu'un client externe peut lire sur une facture. Le filtre de transmission est commun aux outils MCP (list_invoices,
// get_invoice) et à l'API REST publique (/api/v1/invoices). Les filtres bancaires ne s'appliquent qu'à l'API REST : les
// outils MCP renvoient `bank` et `bankTransferPending`, l'API publique jamais. Toute nouvelle route qui renvoie une
// facture doit appeler explicitement ces filtres, aucune garde ne le fait à sa place.

// D-13 : le statut de transmission à la PA n'est pas exposé aux assistants ni aux clés API, la surface reste figée.
export function withoutTransmission(item: InvoiceListItemDto): Omit<InvoiceListItemDto, "transmission"> {
  const copy = { ...item };
  delete copy.transmission;
  return copy;
}

// v1.4 P5 : l'état bancaire (relevé pris en compte, virement en attente) est lu par les assistants MCP pour préparer une
// relance ; l'API REST publique reste figée (extension reportée), elle le retire donc en plus des filtres ci-dessus.
export function withoutBankListState<T extends Pick<InvoiceListItemDto, "bankTransferPending">>(
  item: T,
): Omit<T, "bankTransferPending"> {
  const copy = { ...item };
  delete copy.bankTransferPending;
  return copy;
}

export function withoutBankDetailState<T extends { bank?: unknown }>(detail: T): Omit<T, "bank"> {
  const copy = { ...detail };
  delete copy.bank;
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
