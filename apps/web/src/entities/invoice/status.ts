import type { LegalField, MissingLegalField } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// Métadonnées d'affichage des factures (UI-SPEC phase 6 : Color, Copywriting).
// Les libellés sont des getters : la langue est lue à chaque lecture, jamais à l'import, donc les pages
// qui importent ces tables suivent la langue active sans changement.

export type InvoiceDisplayStatus = "DRAFT" | "ISSUED" | "OVERDUE" | "PAID" | "CREDIT_NOTE";

export const INVOICE_STATUS_META: Record<InvoiceDisplayStatus, { label: string; badge: string }> = {
  DRAFT: {
    get label() {
      return i18n.t("invoice:status.draft");
    },
    badge: "bg-slate-100 text-slate-700",
  },
  ISSUED: {
    get label() {
      return i18n.t("invoice:status.issued");
    },
    badge: "bg-blue-100 text-blue-700",
  },
  OVERDUE: {
    get label() {
      return i18n.t("invoice:status.overdue");
    },
    badge: "bg-red-100 text-red-700",
  },
  PAID: {
    get label() {
      return i18n.t("invoice:status.paid");
    },
    badge: "bg-green-100 text-green-700",
  },
  CREDIT_NOTE: {
    get label() {
      return i18n.t("invoice:status.credit_note");
    },
    badge: "bg-amber-50 text-amber-700",
  },
};

export const FACTURX_STATUS_META: Record<"PENDING" | "DONE" | "FAILED", { label: string; badge: string }> = {
  PENDING: {
    get label() {
      return i18n.t("invoice:facturx_status.pending");
    },
    badge: "bg-yellow-100 text-yellow-700",
  },
  DONE: {
    get label() {
      return i18n.t("invoice:facturx_status.done");
    },
    badge: "bg-green-100 text-green-700",
  },
  FAILED: {
    get label() {
      return i18n.t("invoice:facturx_status.failed");
    },
    badge: "bg-red-100 text-red-700",
  },
};

export const LINE_SOURCE_LABEL: Record<"BUDGET" | "TIME" | "FREE" | "DEPOSIT", string> = {
  get BUDGET() {
    return i18n.t("invoice:line_source.budget");
  },
  get TIME() {
    return i18n.t("invoice:line_source.time");
  },
  get FREE() {
    return i18n.t("invoice:line_source.free");
  },
  get DEPOSIT() {
    return i18n.t("invoice:line_source.deposit");
  },
};

// Remplace les trois constantes OWNER_ONLY_TOOLTIP, LEGAL_INCOMPLETE_TOOLTIP et CREDIT_NOTE_EXISTS_TOOLTIP :
// une chaîne nue ne peut pas porter de getter.
export const INVOICE_TOOLTIP = {
  get ownerOnly() {
    return i18n.t("invoice:tooltip.owner_only");
  },
  get legalIncomplete() {
    return i18n.t("invoice:tooltip.legal_incomplete");
  },
  get creditNoteExists() {
    return i18n.t("invoice:tooltip.credit_note_exists");
  },
};

export const LEGAL_FIELD_LABEL: Record<LegalField, string> = {
  get siret() {
    return i18n.t("invoice:legal_field.siret");
  },
  get siren() {
    return i18n.t("invoice:legal_field.siren");
  },
  get operationCategory() {
    return i18n.t("invoice:legal_field.operation_category");
  },
  get legalStreet() {
    return i18n.t("invoice:legal_field.legal_street");
  },
  get legalPostalCode() {
    return i18n.t("invoice:legal_field.legal_postal_code");
  },
  get legalCity() {
    return i18n.t("invoice:legal_field.legal_city");
  },
  get legalCountry() {
    return i18n.t("invoice:legal_field.legal_country");
  },
  get street() {
    return i18n.t("invoice:legal_field.street");
  },
  get postalCode() {
    return i18n.t("invoice:legal_field.postal_code");
  },
  get city() {
    return i18n.t("invoice:legal_field.city");
  },
  get country() {
    return i18n.t("invoice:legal_field.country");
  },
  get client() {
    return i18n.t("invoice:legal_field.client");
  },
  get vatNumber() {
    return i18n.t("invoice:legal_field.vat_number");
  },
  get routingAddress() {
    return i18n.t("invoice:legal_field.routing_address");
  },
  get dueDate() {
    return i18n.t("invoice:legal_field.due_date");
  },
  get lines() {
    return i18n.t("invoice:legal_field.lines");
  },
};

// Libellé d'une valeur présente mais refusée, par portée et champ (clés littérales). Null : pas de libellé dédié.
function invalidItemLabel(item: MissingLegalField): string | null {
  if (item.scope === "seller" && item.field === "siret") return i18n.t("invoice:legal_invalid.seller_siret");
  if (item.scope === "seller" && item.field === "routingAddress") return i18n.t("invoice:legal_invalid.seller_routing");
  if (item.scope === "buyer" && (item.field === "siren" || item.field === "siret")) {
    return i18n.t("invoice:legal_invalid.buyer_siren");
  }
  if (item.scope === "buyer" && item.field === "routingAddress") return i18n.t("invoice:legal_invalid.buyer_routing");
  if (item.scope === "invoice" && item.field === "dueDate") return i18n.t("invoice:legal_invalid.due_date_past");
  return null;
}

// Le champ `siret` existe côté vendeur ET acheteur : le libellé dépend du scope. Un item `invalid` prend
// son libellé dédié, sinon celui du manque.
export function legalItemLabel(item: MissingLegalField): string {
  if (item.kind === "invalid") {
    const invalid = invalidItemLabel(item);
    if (invalid) return invalid;
  }
  if (item.scope === "buyer" && item.field === "siret") return i18n.t("invoice:legal_field.buyer_siret");
  return LEGAL_FIELD_LABEL[item.field];
}
