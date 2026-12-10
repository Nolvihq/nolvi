// @nolvi/invoicing — SEUL point d'export public du domaine invoicing.
// Frontière posée (FOUND-05) — aucune feature en Phase 1.
export const INVOICING_MODULE = { name: "invoicing" } as const;

// Numérotation légale FR (INV-04) — formateur pur + allocateur gapless sous verrou de ligne.
export {
  formatInvoiceNumber,
  allocateNextNumber,
  type InvoiceSeriesCode,
  type RawTransaction,
} from "./invoice-numbering";

// Write-path facturation (INV-01/02/03/05, TIME-07) — création/édition/suppression de DRAFT + garde
// d'immuabilité. createDraft assemble budget/temps/lignes libres avec claim atomique anti double-billing.
export { InvoicingService } from "./invoicing.service";
export { assertDraft } from "./invoice-guards";

// Émission DRAFT->ISSUED (INV-05/06) — alloue le numéro FA gapless, gèle TVA (computeVatTotals verbatim)
// + identités seller/buyer, persiste les totaux, flip ISSUED, le tout dans UNE basePrisma.$transaction.
export {
  InvoiceIssueService,
  buildIssuanceData,
  isFullyCoveredByDeductions,
  toInvoiceDto,
  type OrgIdentity,
  type ClientIdentity,
  type IssueInvoiceRow,
  type IssueLineRow,
} from "./invoice-issue.service";

// Couture d'émission (v1.3 phase 6, D-07) : appelée dans la transaction d'émission, implémentée par apps/api.
export { INVOICE_ISSUED_HOOK, type InvoiceIssuedHook } from "./invoice-issued-hook";
export { CREDIT_NOTE_ISSUED_HOOK, type CreditNoteIssuedHook } from "./credit-note-issued-hook";

// Avoir (CREDIT_NOTE, INV-09) — seule correction légale : nouvelle facture série AV (compteur
// indépendant), lignes miroir négatées, pointant l'originale (correctedInvoiceId). Original immuable.
export { CreditNoteService } from "./credit-note.service";

// PDF de facture (INV-07) — template HTML autonome (escapeHtml + renderVatBlock réutilisés de
// @nolvi/proposals) + service de rendu/stockage MinIO (clé invoices/{orgId}/{invoiceId}/invoice.pdf).
export { renderInvoiceHtml, type InvoicePdfInput } from "./invoice-template";
export { InvoicePdfService } from "./invoice-pdf.service";

// Factur-X (Phase 3, FX-03) — client HTTP best-effort du microservice Python (jamais de throw, null si
// KO) + mapper pur InvoiceDto -> payload (snapshots figés recopiés verbatim, lineTotal réparti).
export { FacturxClientService } from "./facturx-client.service";
export {
  toFacturxPayload,
  allocateLineTotals,
  invoiceBillingRole,
  depositFacts,
  type DepositFacts,
  type FacturxPayload,
  type FacturxLine,
  type InvoiceBillingRole,
} from "./facturx-payload";
