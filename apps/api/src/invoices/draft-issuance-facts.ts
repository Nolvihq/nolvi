import { isFullyCoveredByDeductions } from "@kessel/invoicing";
import { computeVatTotals } from "@kessel/shared";

type Decimalish = string | number | { toString(): string };

export interface DraftIssuanceFacts {
  depositPaymentId: string | null;
  lines: { quantity: Decimalish; unitPrice: Decimalish; vatRate: Decimalish }[];
}

// L'échéance est exigée à l'émission (D-16), sauf deux exemptions décidées ici, une seule fois, côté serveur :
// - brouillon d'acompte : la facture naît payée (Phase 3, 386), il n'y a rien à échoir ;
// - net à payer nul : les reprises d'acompte couvrent tout le TTC (Phase 3 D-11). Une facture à 0 € sans ligne
//   négative garde son comportement actuel et reste soumise à l'échéance.
export function isDueDateRequired(draft: DraftIssuanceFacts, vatRegime: "FRANCHISE" | "NORMAL" | "INTRACOM"): boolean {
  if (draft.depositPaymentId !== null) return false;
  const totals = computeVatTotals(
    draft.lines.map((l) => ({ unitPrice: l.unitPrice.toString(), quantity: l.quantity.toString(), vatRate: Number(l.vatRate) })),
    vatRegime,
  );
  return !isFullyCoveredByDeductions(draft.lines, totals.ttc);
}
