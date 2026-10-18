import type { LegalField, MissingLegalField } from "@kessel/shared";

// Métadonnées d'affichage des factures (UI-SPEC phase 6 : Color, Copywriting).

export type InvoiceDisplayStatus = "DRAFT" | "ISSUED" | "OVERDUE" | "PAID" | "CREDIT_NOTE";

export const INVOICE_STATUS_META: Record<InvoiceDisplayStatus, { label: string; badge: string }> = {
  DRAFT: { label: "Brouillon", badge: "bg-slate-100 text-slate-700" },
  ISSUED: { label: "Émise", badge: "bg-blue-100 text-blue-700" },
  OVERDUE: { label: "En retard", badge: "bg-red-100 text-red-700" },
  PAID: { label: "Payée", badge: "bg-green-100 text-green-700" },
  CREDIT_NOTE: { label: "Avoir", badge: "bg-amber-50 text-amber-700" },
};

export const FACTURX_STATUS_META: Record<"PENDING" | "DONE" | "FAILED", { label: string; badge: string }> = {
  PENDING: { label: "En cours", badge: "bg-yellow-100 text-yellow-700" },
  DONE: { label: "Prêt", badge: "bg-green-100 text-green-700" },
  FAILED: { label: "Échec", badge: "bg-red-100 text-red-700" },
};

export const LINE_SOURCE_LABEL = { BUDGET: "Budget", TIME: "Temps", FREE: "Libre" } as const;

export const OWNER_ONLY_TOOLTIP = "Réservé au propriétaire de l'organisation.";
export const LEGAL_INCOMPLETE_TOOLTIP = "Complétez l'identité légale avant d'émettre.";
export const CREDIT_NOTE_EXISTS_TOOLTIP = "Un avoir existe déjà pour cette facture.";

export const LEGAL_FIELD_LABEL: Record<LegalField, string> = {
  siren: "SIREN de votre organisation",
  legalStreet: "Adresse légale : rue",
  legalPostalCode: "Adresse légale : code postal",
  legalCity: "Adresse légale : ville",
  legalCountry: "Adresse légale : pays",
  street: "Adresse du client : rue",
  postalCode: "Adresse du client : code postal",
  city: "Adresse du client : ville",
  country: "Adresse du client : pays",
  client: "Aucun client rattaché. Rattachez un client avant d'émettre.",
};

export const BUYER_SIREN_LABEL = "SIREN/SIRET du client (clients français)";

// Le champ `siren` existe côté vendeur ET acheteur : le libellé dépend du scope.
export function legalItemLabel(item: MissingLegalField): string {
  if (item.scope === "buyer" && item.field === "siren") return BUYER_SIREN_LABEL;
  return LEGAL_FIELD_LABEL[item.field];
}
