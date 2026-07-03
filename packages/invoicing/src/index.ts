// @kessel/invoicing — SEUL point d'export public du domaine invoicing.
// Frontière posée (FOUND-05) — aucune feature en Phase 1.
export const INVOICING_MODULE = { name: "invoicing" } as const;

// Numérotation légale FR (INV-04) — formateur pur + allocateur gapless sous verrou de ligne.
export {
  formatInvoiceNumber,
  allocateNextNumber,
  type InvoiceSeriesCode,
  type RawTransaction,
} from "./invoice-numbering";
