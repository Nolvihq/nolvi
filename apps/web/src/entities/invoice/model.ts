import type {
  DeliveryAddress,
  InvoiceDocType,
  InvoiceLineDto,
  InvoiceStatus,
  LegalField,
  LegalScope,
  MissingLegalField,
  OperationCategory,
} from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { roleFlags } from "@/shared/lib/use-is-owner";
import { LINE_SOURCE_LABEL, type InvoiceDisplayStatus } from "./status";

export { computeLegalChecklist, OPERATION_CATEGORY_LABEL } from "@kessel/shared";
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
  payLinkEnabled: boolean;
  payLinkDisabledReason: "nothing-due" | null;
  showMarkPaid: boolean;
  markPaidEnabled: boolean;
  markPaidDisabledReason: "role" | "credit-note" | null;
  paidNotice: boolean;
  showReminder: boolean;
  canSendEmail: boolean;
  canSendReminderEmail: boolean;
  showCreditNote: boolean;
  creditNoteEnabled: boolean;
  creditNoteDisabledReason: "role" | "exists" | null;
  showRegenerate: boolean;
}

/** Actions contextuelles du détail (UI-SPEC : B-04 viewer/non-owner, B-06, B-07, B-13, D-17). */
export function invoiceActionFlags(
  inv: {
    status: InvoiceStatus;
    docType: InvoiceDocType;
    dueDate: string | null;
    hasCreditNote: boolean;
    ttcTotal?: string | null;
  },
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

  const isPayable = display === "ISSUED" || display === "OVERDUE";
  const ttcScaled = inv.ttcTotal == null ? null : toScaledInt(inv.ttcTotal);
  const nothingDue = ttcScaled !== null && ttcScaled <= BigInt(0);

  let markPaidDisabledReason: "role" | "credit-note" | null = null;
  if (!isOwner) markPaidDisabledReason = "role";
  else if (inv.hasCreditNote) markPaidDisabledReason = "credit-note";
  const showMarkPaid = writer && isPayable;

  return {
    canEditDraft: writer && isDraft,
    showIssue: writer && isDraft,
    issueEnabled: writer && isDraft && issue.allowed,
    issueDisabledReason: writer && isDraft ? issue.reason : null,
    showDelete: writer && isDraft,
    showDownloads: !isDraft,
    // Une facture déjà avoirée n'est plus payable (D-17).
    showPayLink: writer && isPayable && !inv.hasCreditNote,
    // Rien à régler (TTC ≤ 0, ex. acompte déduit) : pas de PaymentIntent possible (D-11).
    payLinkEnabled: !nothingDue,
    payLinkDisabledReason: nothingDue ? "nothing-due" : null,
    showMarkPaid,
    markPaidEnabled: showMarkPaid && markPaidDisabledReason === null,
    markPaidDisabledReason: showMarkPaid ? markPaidDisabledReason : null,
    paidNotice: display === "PAID",
    // Une facture avoirée est annulée : aucune relance de paiement (WR-02, serveur refuse aussi).
    showReminder: writer && display === "OVERDUE" && !inv.hasCreditNote,
    // D-06.3 : facture émise/échue/payée (jamais brouillon ni avoir), non-viewer.
    canSendEmail: writer && !isDraft && !isCreditNote,
    // D-06.2 : le serveur refuse la relance d'une facture non échue (400) ; même garde que showReminder.
    canSendReminderEmail: writer && display === "OVERDUE" && !inv.hasCreditNote,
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

/** 409 « budget déjà facturé » : id de la facture existante portée par le corps d'erreur, sinon null. */
export function conflictInvoiceId(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body;
  if (typeof body !== "object" || body === null) return null;
  const id = (body as { invoiceId?: unknown }).invoiceId;
  return typeof id === "string" ? id : null;
}

/** D-11 : ligne BUDGET à quantité négative d'une facture = acompte déduit (jamais sur un avoir). */
export function isDepositDeductionLine(
  line: Pick<InvoiceLineDto, "sourceType" | "quantity">,
  docType: InvoiceDocType,
): boolean {
  return docType === "INVOICE" && line.sourceType === "BUDGET" && line.quantity.trim().startsWith("-");
}

export const DEPOSIT_DEDUCTION_LABEL = "Acompte déduit";

export function lineOriginLabel(line: Pick<InvoiceLineDto, "sourceType" | "quantity">, docType: InvoiceDocType): string {
  return isDepositDeductionLine(line, docType) ? DEPOSIT_DEDUCTION_LABEL : LINE_SOURCE_LABEL[line.sourceType];
}

const AMOUNT_SCALE_DECIMALS = 4;
const CENTS_DECIMALS = 2;
const PERCENT = 100;

// "12.5" -> 125000n (4 décimales) ; entier BigInt, jamais de flottant pour un montant (T-6-12).
function toScaledInt(value: string): bigint | null {
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const fraction = (match[3] ?? "").padEnd(AMOUNT_SCALE_DECIMALS, "0").slice(0, AMOUNT_SCALE_DECIMALS);
  const scaled = BigInt(match[2] + fraction);
  return match[1] ? -scaled : scaled;
}

/** Total HT d'une ligne = quantité x PU, en centimes entiers (arrondi half-up), "x.yy" ; null si illisible. */
export function lineTotalHt(quantity: string, unitPrice: string): string | null {
  const q = toScaledInt(quantity);
  const p = toScaledInt(unitPrice);
  if (q === null || p === null) return null;
  const product = q * p; // échelle 10^8
  const divisor = BigInt(10) ** BigInt(AMOUNT_SCALE_DECIMALS * 2 - CENTS_DECIMALS);
  const negative = product < BigInt(0);
  const abs = negative ? -product : product;
  const cents = (abs + divisor / BigInt(2)) / divisor;
  const whole = cents / BigInt(PERCENT);
  const frac = (cents % BigInt(PERCENT)).toString().padStart(CENTS_DECIMALS, "0");
  return `${negative && cents !== BigInt(0) ? "-" : ""}${whole.toString()}.${frac}`;
}

/** Taux de TVA affiché : "0.2000" -> "20 %", "0.0550" -> "5,5 %". */
export function formatVatRate(vatRate: string): string {
  const n = Number(vatRate);
  if (Number.isNaN(n)) return vatRate;
  const percent = Number((n * PERCENT).toFixed(AMOUNT_SCALE_DECIMALS));
  return `${String(percent).replace(".", ",")} %`;
}

/** ISO complet -> JJ/MM/AAAA (jour calendaire Paris). */
export function formatDateParis(iso: string): string {
  const [year, month, day] = parisDate(new Date(iso)).split("-");
  return `${day}/${month}/${year}`;
}

const LEGAL_SCOPES: readonly LegalScope[] = ["seller", "buyer", "invoice"];

/** 400 LEGAL_IDENTITY_INCOMPLETE (émission, avoir) : manques lus de façon défensive, sinon null. */
export function legalMissingFromError(error: unknown): MissingLegalField[] | null {
  if (!(error instanceof ApiError) || error.status !== 400) return null;
  const body = error.body;
  if (typeof body !== "object" || body === null) return null;
  const { code, missing } = body as { code?: unknown; missing?: unknown };
  if (code !== "LEGAL_IDENTITY_INCOMPLETE" || !Array.isArray(missing)) return null;
  const items: MissingLegalField[] = [];
  for (const entry of missing) {
    if (typeof entry !== "object" || entry === null) continue;
    const { scope, field } = entry as { scope?: unknown; field?: unknown };
    if (typeof field !== "string" || !LEGAL_SCOPES.includes(scope as LegalScope)) continue;
    items.push({ scope: scope as LegalScope, field: field as LegalField });
  }
  return items;
}

export interface DeliveryAddressDraft {
  street: string;
  postalCode: string;
  city: string;
  country: string;
}

export const EMPTY_DELIVERY_ADDRESS: DeliveryAddressDraft = { street: "", postalCode: "", city: "", country: "FR" };

export function deliveryAddressFromInvoice(address: DeliveryAddress | null | undefined): DeliveryAddressDraft {
  return address ? { ...address } : { ...EMPTY_DELIVERY_ADDRESS };
}

/** D-12 : l'adresse de livraison n'existe que pour les biens (ou biens et services). */
export function isDeliverySectionVisible(category: OperationCategory | null): boolean {
  return category === "GOODS" || category === "MIXED";
}

function isAddressBlank(draft: DeliveryAddressDraft): boolean {
  return [draft.street, draft.postalCode, draft.city].every((v) => v.trim() === "");
}

export interface DeliveryAddressErrors {
  address?: string;
  country?: string;
}

/** Tout-ou-rien : rue, code postal et ville vides = pas d'adresse ; sinon tous requis, pays compris. */
export function deliveryAddressErrors(draft: DeliveryAddressDraft): DeliveryAddressErrors {
  if (isAddressBlank(draft)) return {};
  const errors: DeliveryAddressErrors = {};
  if ([draft.street, draft.postalCode, draft.city].some((v) => v.trim() === "")) {
    errors.address = "Complétez la rue, le code postal et la ville, ou videz l'adresse.";
  }
  if (draft.country.trim() === "") errors.country = "Choisissez un pays pour l'adresse de livraison.";
  return errors;
}

/** Payload PATCH : null pour des services ou une adresse vide (le serveur force aussi null en services). */
export function toDeliveryAddressPayload(
  category: OperationCategory | null,
  draft: DeliveryAddressDraft,
): DeliveryAddress | null {
  if (!isDeliverySectionVisible(category) || isAddressBlank(draft)) return null;
  return {
    street: draft.street.trim(),
    postalCode: draft.postalCode.trim(),
    city: draft.city.trim(),
    country: draft.country.trim().toUpperCase(),
  };
}
