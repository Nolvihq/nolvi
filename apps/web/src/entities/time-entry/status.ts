import type { TimeEntryStatus } from "@kessel/shared";
import type { LockReason } from "./model";

// TIME_ENTRY_STATUS_META — SOURCE UNIQUE du mapping statut -> (label FR + classes badge), 05-UI-SPEC §Color.
export const TIME_ENTRY_STATUS_META: Record<TimeEntryStatus, { label: string; badge: string }> = {
  DRAFT: { label: "Brouillon", badge: "bg-slate-100 text-slate-700" },
  SUBMITTED: { label: "Soumis", badge: "bg-blue-100 text-blue-700" },
  APPROVED: { label: "Approuvé", badge: "bg-green-100 text-green-700" },
  REJECTED: { label: "Rejeté", badge: "bg-red-100 text-red-700" },
};

// Une saisie facturée affiche ce badge à la place de son statut (TIME-07).
export const INVOICED_BADGE = { label: "Facturé", badge: "bg-slate-200 text-slate-800" } as const;

export const LOCK_TOOLTIPS: Record<LockReason, string> = {
  submitted: "Verrouillée : en attente d'approbation.",
  approved: "Verrouillée : saisie approuvée.",
  invoiced: "Verrouillée : saisie facturée.",
};

export const REJECTED_TOOLTIP = "Rejetée : modifiez la saisie pour la repasser en brouillon.";
