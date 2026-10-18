import type { InvoiceDocType, InvoiceStatus, MissingLegalField } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { roleFlags } from "@/shared/lib/use-is-owner";
import type { InvoiceDisplayStatus } from "./status";

export { computeLegalChecklist } from "@kessel/shared";
export type { MissingLegalField } from "@kessel/shared";

// Règles d'affichage des factures (pures, testées). Le serveur reste l'autorité (403/400) ;
// ici on ne fait que de l'aide UX (T-6-11 : fail-closed sur le rôle).

const PARIS_TZ = "Europe/Paris";
const MS_PER_DAY = 86_400_000;
const MINUS_SIGN = "−";
const QUANTITY_DECIMALS = 4;

const PARIS_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: PARIS_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Date calendaire Europe/Paris au format YYYY-MM-DD. */
export function parisDate(d: Date): string {
  return PARIS_DATE.format(d);
}

function dayNumber(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

/** En retard = ISSUED et échéance (jour calendaire Paris) strictement avant aujourd'hui (Paris). */
export function isOverdue(inv: { status: InvoiceStatus; dueDate: string | null }, now: Date = new Date()): boolean {
  if (inv.status !== "ISSUED" || inv.dueDate === null) return false;
  return parisDate(new Date(inv.dueDate)) < parisDate(now);
}

export function daysOverdue(dueDate: string, now: Date = new Date()): number {
  const diff = dayNumber(parisDate(now)) - dayNumber(parisDate(new Date(dueDate)));
  return Math.max(0, diff);
}

/** Statut affiché dérivé : l'avoir prime, puis le retard. */
export function deriveInvoiceDisplayStatus(
  inv: { status: InvoiceStatus; docType: InvoiceDocType; dueDate: string | null },
  now?: Date,
): InvoiceDisplayStatus {
  if (inv.docType === "CREDIT_NOTE") return "CREDIT_NOTE";
  if (inv.status === "DRAFT") return "DRAFT";
  if (inv.status === "PAID") return "PAID";
  return isOverdue(inv, now) ? "OVERDUE" : "ISSUED";
}

export type IssueBlockReason = "role" | "legal" | null;

/** Émission : rôle testé d'abord (fail-closed), puis checklist légale. */
export function canIssue(
  role: string | null,
  missing: readonly MissingLegalField[],
): { allowed: boolean; reason: IssueBlockReason } {
  if (!roleFlags(role).isOwner) return { allowed: false, reason: "role" };
  if (missing.length > 0) return { allowed: false, reason: "legal" };
  return { allowed: true, reason: null };
}

export interface InvoiceActionFlags {
  canEditDraft: boolean;
  showIssue: boolean;
  issueEnabled: boolean;
  issueDisabledReason: IssueBlockReason;
  showDelete: boolean;
  showDownloads: boolean;
  showPayLink: boolean;
  paidNotice: boolean;
  showReminder: boolean;
  showCreditNote: boolean;
  creditNoteEnabled: boolean;
  creditNoteDisabledReason: "role" | "exists" | null;
  showRegenerate: boolean;
}

/** Actions contextuelles du détail (UI-SPEC : B-04 viewer/non-owner, B-06, B-07, B-13, D-17). */
export function invoiceActionFlags(
  inv: { status: InvoiceStatus; docType: InvoiceDocType; dueDate: string | null; hasCreditNote: boolean },
  role: string | null,
  missing: readonly MissingLegalField[],
  now?: Date,
): InvoiceActionFlags {
  const { isOwner, isViewer } = roleFlags(role);
  const display = deriveInvoiceDisplayStatus(inv, now);
  const isDraft = display === "DRAFT";
  const isCreditNote = display === "CREDIT_NOTE";
  const writer = !isViewer;

  const issue = canIssue(role, missing);
  const canCreditNote = writer && !isDraft && !isCreditNote;

  let creditNoteDisabledReason: "role" | "exists" | null = null;
  if (!isOwner) creditNoteDisabledReason = "role";
  else if (inv.hasCreditNote) creditNoteDisabledReason = "exists";

  return {
    canEditDraft: writer && isDraft,
    showIssue: writer && isDraft,
    issueEnabled: writer && isDraft && issue.allowed,
    issueDisabledReason: writer && isDraft ? issue.reason : null,
    showDelete: writer && isDraft,
    showDownloads: !isDraft,
    // Une facture déjà avoirée n'est plus payable (D-17).
    showPayLink: writer && (display === "ISSUED" || display === "OVERDUE") && !inv.hasCreditNote,
    paidNotice: display === "PAID",
    showReminder: writer && display === "OVERDUE",
    showCreditNote: canCreditNote,
    creditNoteEnabled: canCreditNote && creditNoteDisabledReason === null,
    creditNoteDisabledReason: canCreditNote ? creditNoteDisabledReason : null,
    showRegenerate: isOwner && !isDraft,
  };
}

export function invoiceTitle(inv: {
  docType: InvoiceDocType;
  status: InvoiceStatus;
  invoiceNumber: string | null;
}): string {
  if (inv.invoiceNumber === null) return "Brouillon de facture";
  return inv.docType === "CREDIT_NOTE" ? `Avoir ${inv.invoiceNumber}` : `Facture ${inv.invoiceNumber}`;
}

/** Quantité affichée : max 4 décimales, zéros de fin supprimés, virgule, moins typographique. */
export function formatQuantity(q: string): string {
  const n = Number(q);
  if (Number.isNaN(n)) return q;
  const fixed = Math.abs(n).toFixed(QUANTITY_DECIMALS).replace(/\.?0+$/, "");
  const text = fixed.replace(".", ",");
  return n < 0 ? `${MINUS_SIGN}${text}` : text;
}

/** Message de toast selon le statut HTTP ; repli sur `fallback` (réseau, statut non prévu). */
export function mutationErrorMessage(
  error: unknown,
  byStatus: Partial<Record<number, string>>,
  fallback: string,
): string {
  if (error instanceof ApiError) return byStatus[error.status] ?? fallback;
  return fallback;
}
