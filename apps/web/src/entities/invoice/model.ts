import type {
  DeliveryAddress,
  DepositEmailStatus,
  DepositRef,
  DepositSnapshot,
  InvoiceDetailDto,
  InvoiceDocType,
  InvoiceLineDto,
  InvoiceListItemDto,
  InvoiceStatus,
  LegalField,
  LegalScope,
  MissingLegalField,
  OperationCategory,
} from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { roleFlags } from "@/shared/lib/use-is-owner";
import { formatEur } from "@/shared/lib/format-eur";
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

export type CreditNoteBlockReason = "role" | "exists" | "cited";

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
  canAttachClient: boolean;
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
  creditNoteDisabledReason: CreditNoteBlockReason | null;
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
    isDeposit?: boolean;
    citedCount?: number;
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
  // D-05, D-06 : un brouillon d'acompte vient du paiement encaissé, ni éditable ni supprimable.
  const lockedDeposit = inv.isDeposit === true && isDraft;

  const issue = canIssue(role, missing);
  const canCreditNote = writer && !isDraft && !isCreditNote;

  // D-20 : priorité role, puis exists, puis cited (acompte repris par une facture active).
  let creditNoteDisabledReason: CreditNoteBlockReason | null = null;
  if (!isOwner) creditNoteDisabledReason = "role";
  else if (inv.hasCreditNote) creditNoteDisabledReason = "exists";
  else if (inv.isDeposit === true && (inv.citedCount ?? 0) > 0) creditNoteDisabledReason = "cited";

  const isPayable = display === "ISSUED" || display === "OVERDUE";
  const ttcScaled = inv.ttcTotal == null ? null : toScaledInt(inv.ttcTotal);
  const nothingDue = ttcScaled !== null && ttcScaled <= BigInt(0);

  let markPaidDisabledReason: "role" | "credit-note" | null = null;
  if (!isOwner) markPaidDisabledReason = "role";
  else if (inv.hasCreditNote) markPaidDisabledReason = "credit-note";
  const showMarkPaid = writer && isPayable;

  return {
    canEditDraft: writer && isDraft && !lockedDeposit,
    showIssue: writer && isDraft,
    issueEnabled: writer && isDraft && issue.allowed,
    issueDisabledReason: writer && isDraft ? issue.reason : null,
    showDelete: writer && isDraft && !lockedDeposit,
    canAttachClient: writer && isDraft,
    showDownloads: !isDraft,
    // Une facture déjà avoirée n'est plus payable (D-17).
    showPayLink: writer && isPayable && !inv.hasCreditNote,
    // Rien à régler (TTC ≤ 0, ex. acompte déduit) : pas de PaymentIntent possible (D-11).
    payLinkEnabled: !nothingDue,
    payLinkDisabledReason: nothingDue ? "nothing-due" : null,
    showMarkPaid,
    markPaidEnabled: showMarkPaid && markPaidDisabledReason === null,
    markPaidDisabledReason: showMarkPaid ? markPaidDisabledReason : null,
    // D-11 : une facture couverte par les acomptes (TTC nul) n'avait rien à payer, pas de « déjà payée ».
    paidNotice: display === "PAID" && !nothingDue,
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

/**
 * G-03-10 : le taux se corrige sur le seul brouillon d'acompte créé au taux par défaut (budget illisible), en régime
 * de TVA normal, par un non-viewer. Aide UX : le serveur reste l'autorité (403 DEPOSIT_DRAFT_LOCKED, 400).
 */
export function canCorrectDepositRate(
  inv: {
    status: InvoiceStatus;
    docType: InvoiceDocType;
    isDeposit?: boolean;
    depositSnapshot?: DepositSnapshot | null;
  },
  role: string | null,
  vatRegime: string | null,
): boolean {
  const writer = role !== null && !roleFlags(role).isViewer;
  return (
    writer &&
    vatRegime === "NORMAL" &&
    inv.status === "DRAFT" &&
    inv.docType === "INVOICE" &&
    inv.isDeposit === true &&
    inv.depositSnapshot?.rateFallback === true
  );
}

export function invoiceTitle(inv: {
  docType: InvoiceDocType;
  status: InvoiceStatus;
  invoiceNumber: string | null;
  isDeposit?: boolean;
}): string {
  const isDeposit = inv.isDeposit === true && inv.docType === "INVOICE";
  if (inv.invoiceNumber === null) return isDeposit ? "Brouillon de facture d'acompte" : "Brouillon de facture";
  if (inv.docType === "CREDIT_NOTE") return `Avoir ${inv.invoiceNumber}`;
  return isDeposit ? `Facture d'acompte ${inv.invoiceNumber}` : `Facture ${inv.invoiceNumber}`;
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

/** Code métier du corps d'erreur (jamais le statut seul, D-20, D-22) ; null si absent ou d'un autre type. */
export function apiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body;
  if (typeof body !== "object" || body === null) return null;
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

function errorBodyField(error: unknown, code: string, field: string): unknown {
  if (apiErrorCode(error) !== code) return undefined;
  return ((error as ApiError).body as Record<string, unknown>)[field];
}

/** D-22 : 409 DEPOSIT_DRAFT_PENDING, identifiant de la facture d'acompte encore en brouillon. */
export function depositDraftIdFromError(error: unknown): string | null {
  const id = errorBodyField(error, "DEPOSIT_DRAFT_PENDING", "depositInvoiceId");
  return typeof id === "string" ? id : null;
}

/** D-20 : 409 DEPOSIT_CITED, factures qui reprennent l'acompte ; entrées illisibles ignorées. */
export function citedByFromError(error: unknown): { id: string; invoiceNumber: string | null }[] {
  const raw = errorBodyField(error, "DEPOSIT_CITED", "citedBy");
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { id, invoiceNumber } = entry as { id?: unknown; invoiceNumber?: unknown };
    if (typeof id !== "string") return [];
    return [{ id, invoiceNumber: typeof invoiceNumber === "string" ? invoiceNumber : null }];
  });
}

export interface UndeductedDepositEntry {
  ref: DepositRef;
  invoiceNumber: string | null;
  collectedAt: string;
}

export interface UndeductedDeposits {
  entries: UndeductedDepositEntry[];
  depositRefs: DepositRef[];
}

const DEPOSIT_REF_KINDS: readonly DepositRef["kind"][] = ["INVOICE", "PAYMENT"];

function readDepositRef(raw: unknown): DepositRef | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { kind, id } = raw as { kind?: unknown; id?: unknown };
  if (typeof id !== "string" || !DEPOSIT_REF_KINDS.includes(kind as DepositRef["kind"])) return null;
  return { kind: kind as DepositRef["kind"], id };
}

function readUndeductedEntry(raw: unknown): UndeductedDepositEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { ref, invoiceNumber, collectedAt } = raw as { ref?: unknown; invoiceNumber?: unknown; collectedAt?: unknown };
  const depositRef = readDepositRef(ref);
  if (depositRef === null || typeof collectedAt !== "string") return null;
  return { ref: depositRef, invoiceNumber: typeof invoiceNumber === "string" ? invoiceNumber : null, collectedAt };
}

/**
 * CR-01 : 409 DEPOSIT_AVAILABLE_UNSELECTED, acomptes qu'un solde laisse de côté et sélection complète à renvoyer au
 * PATCH. Entrées illisibles ignorées ; null sans entrée lisible ou sans sélection exploitable.
 */
export function undeductedDepositsFromError(error: unknown): UndeductedDeposits | null {
  const code = "DEPOSIT_AVAILABLE_UNSELECTED";
  const rawEntries = errorBodyField(error, code, "undeducted");
  const rawRefs = errorBodyField(error, code, "depositRefs");
  if (!Array.isArray(rawEntries) || !Array.isArray(rawRefs)) return null;
  const entries = rawEntries.flatMap((raw: unknown) => {
    const entry = readUndeductedEntry(raw);
    return entry === null ? [] : [entry];
  });
  const depositRefs = rawRefs.flatMap((raw: unknown) => {
    const ref = readDepositRef(raw);
    return ref === null ? [] : [ref];
  });
  if (entries.length === 0 || depositRefs.length === 0 || depositRefs.length !== rawRefs.length) return null;
  return { entries, depositRefs };
}

export interface UndeductedDepositCopy {
  title: string;
  sentence: string;
  success: string;
}

/** CR-01 : textes du refus d'un solde dont `count` acomptes ne sont pas déduits (singulier, pluriel). */
export function undeductedDepositCopy(count: number): UndeductedDepositCopy {
  if (count === 1) {
    return {
      title: "Un acompte du projet n'est pas déduit de ce solde.",
      sentence: "Le client l'a déjà payé : déduisez-le de ce solde avant d'émettre.",
      success: "Acompte déduit. Vérifiez le net à payer, puis émettez la facture.",
    };
  }
  return {
    title: `${count} acomptes du projet ne sont pas déduits de ce solde.`,
    sentence: "Le client les a déjà payés : déduisez-les de ce solde avant d'émettre.",
    success: "Acomptes déduits. Vérifiez le net à payer, puis émettez la facture.",
  };
}

/** CR-01 : libellé d'un acompte non déduit, même forme que la section « Acomptes à déduire ». */
export function undeductedDepositLabel(entry: Pick<UndeductedDepositEntry, "invoiceNumber" | "collectedAt">): string {
  const date = formatDateParis(entry.collectedAt);
  return entry.invoiceNumber === null
    ? `Acompte encaissé le ${date} (sans facture)`
    : `Acompte ${entry.invoiceNumber} · ${date}`;
}

/** 409 « budget déjà facturé » : id de la facture existante portée par le corps d'erreur, sinon null. */
export function conflictInvoiceId(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body;
  if (typeof body !== "object" || body === null) return null;
  const id = (body as { invoiceId?: unknown }).invoiceId;
  return typeof id === "string" ? id : null;
}

/**
 * D-07, D-18 : ligne de reprise d'acompte d'une facture = ligne DEPOSIT négative, ou ancienne ligne BUDGET
 * négative (factures antérieures à la phase). Jamais sur un avoir, jamais la ligne DEPOSIT positive d'un acompte.
 */
export function isDepositDeductionLine(
  line: Pick<InvoiceLineDto, "sourceType" | "quantity">,
  docType: InvoiceDocType,
): boolean {
  if (docType !== "INVOICE") return false;
  if (line.sourceType !== "DEPOSIT" && line.sourceType !== "BUDGET") return false;
  return line.quantity.trim().startsWith("-");
}

/**
 * Un solde = facture portant une ligne BUDGET de quantité strictement positive (hors reprise, hors avoir) : c'est la
 * portée de la garde CR-01 du serveur (plan 03-17). Ne sert qu'à choisir un texte, le serveur reste l'autorité.
 */
export function isBalanceInvoice(inv: {
  docType: InvoiceDocType;
  lines: readonly Pick<InvoiceLineDto, "sourceType" | "quantity">[];
}): boolean {
  if (inv.docType !== "INVOICE") return false;
  return inv.lines.some((line) => {
    if (line.sourceType !== "BUDGET" || isDepositDeductionLine(line, inv.docType)) return false;
    const scaled = toScaledInt(line.quantity);
    return scaled !== null && scaled > BigInt(0);
  });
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

/** D-11 : facture payée dont le net à payer est nul grâce aux reprises (TTC exactement nul, sans flottant). */
export function isFullyCoveredByDeposits(inv: {
  status: InvoiceStatus;
  ttcTotal: string | null;
  lines: readonly Pick<InvoiceLineDto, "sourceType" | "quantity">[];
  docType: InvoiceDocType;
}): boolean {
  if (inv.status !== "PAID" || inv.ttcTotal === null) return false;
  if (toScaledInt(inv.ttcTotal) !== BigInt(0)) return false;
  return inv.lines.some((l) => isDepositDeductionLine(l, inv.docType));
}

/** D-23 : note d'écart d'arrondi (valeur absolue en euros), null sans écart ou sans montant encaissé. */
export function roundingGapNote(gapCents: number | null, collectedAmountTtc: string | null): string | null {
  if (gapCents === null || gapCents === 0 || collectedAmountTtc === null) return null;
  const gap = formatEur(Math.abs(gapCents) / PERCENT);
  return `Écart de ${gap} entre le TTC de la facture et le montant encaissé (${formatEur(collectedAmountTtc)}) : arrondi du HT et de la TVA.`;
}

const AUTO_EMAIL_NOTICES: Partial<Record<DepositEmailStatus, { tone: "red" | "amber"; text: string }>> = {
  FAILED: {
    tone: "red",
    text: "L'envoi par email a échoué. L'émission de la facture n'est pas affectée. Renvoyez-la avec « Envoyer par email ».",
  },
  NO_SMTP: {
    tone: "amber",
    text: "Email non envoyé : SMTP non configuré. Téléchargez le PDF pour l'envoyer vous-même.",
  },
  NO_RECIPIENT: {
    tone: "amber",
    text: "Email non envoyé : le contact du deal n'a pas d'adresse email. Utilisez « Envoyer par email » pour saisir le destinataire.",
  },
};

/** D-19 : bloc d'avertissement de l'envoi automatique ; SENT, PENDING et absence d'envoi n'en ont pas. */
export function autoEmailNotice(email: InvoiceDetailDto["autoEmail"]): { tone: "red" | "amber"; text: string } | null {
  return email ? (AUTO_EMAIL_NOTICES[email.status] ?? null) : null;
}

export interface DepositDraftBanner {
  title: string;
  body: string;
  linkLabel: string;
  href: string;
}

/** D-04 : bandeau global des factures d'acompte restées en brouillon ; null s'il n'y en a aucune. */
export function depositDraftBanner(items: readonly InvoiceListItemDto[]): DepositDraftBanner | null {
  const drafts = items.filter((i) => i.isDeposit && i.status === "DRAFT" && i.docType === "INVOICE");
  if (drafts.length === 0) return null;
  if (drafts.length === 1) {
    return {
      title: "Une facture d'acompte attend d'être émise.",
      body: "Le paiement du client est enregistré. Vérifiez le brouillon, complétez ce qui manque, puis émettez-le en un clic.",
      linkLabel: "Voir le brouillon",
      href: `/invoices/${drafts[0].id}`,
    };
  }
  return {
    title: `${drafts.length} factures d'acompte attendent d'être émises.`,
    body: "Les paiements des clients sont enregistrés. Vérifiez chaque brouillon, complétez ce qui manque, puis émettez-le en un clic.",
    linkLabel: "Voir les brouillons",
    href: "/invoices?status=DRAFT",
  };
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
