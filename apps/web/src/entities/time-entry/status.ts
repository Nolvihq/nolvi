import type { TimeEntryStatus } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import type { LockReason } from "./model";

// TIME_ENTRY_STATUS_META — SOURCE UNIQUE du mapping statut -> (label + classes badge), 05-UI-SPEC §Color.
// Les libellés sont des getters : le texte est résolu à la lecture, dans la langue active (I18N-01).
export const TIME_ENTRY_STATUS_META: Record<TimeEntryStatus, { label: string; badge: string }> = {
  DRAFT: {
    get label() {
      return i18n.t("time-entry:status.draft");
    },
    badge: "bg-slate-100 text-slate-700",
  },
  SUBMITTED: {
    get label() {
      return i18n.t("time-entry:status.submitted");
    },
    badge: "bg-blue-100 text-blue-700",
  },
  APPROVED: {
    get label() {
      return i18n.t("time-entry:status.approved");
    },
    badge: "bg-green-100 text-green-700",
  },
  REJECTED: {
    get label() {
      return i18n.t("time-entry:status.rejected");
    },
    badge: "bg-red-100 text-red-700",
  },
};

// Une saisie facturée affiche ce badge à la place de son statut (TIME-07).
export const INVOICED_BADGE = {
  get label() {
    return i18n.t("time-entry:status.invoiced");
  },
  badge: "bg-slate-200 text-slate-800",
} as const;

// Saisie incluse dans un brouillon de facture : ambre, distinct du badge slate « Brouillon » (statut de saisie).
export const DRAFT_INVOICE_BADGE = {
  get label() {
    return i18n.t("time-entry:status.draft_invoice");
  },
  badge: "bg-amber-50 text-amber-700",
} as const;

export const LOCK_TOOLTIPS: Record<LockReason, string> = {
  get submitted() {
    return i18n.t("time-entry:lock.submitted");
  },
  get approved() {
    return i18n.t("time-entry:lock.approved");
  },
  get invoiced() {
    return i18n.t("time-entry:lock.invoiced");
  },
  get "draft-invoice"() {
    return i18n.t("time-entry:lock.draft_invoice");
  },
};

// Fonction et non constante : le texte suit la langue active, une constante resterait figée à l'import.
export function rejectedTooltip(): string {
  return i18n.t("time-entry:lock.rejected");
}
