import type {
  CreateInvoiceInput,
  DepositRef,
  InvoiceDocType,
  InvoiceLineDto,
  InvoiceLineInput,
  InvoiceLineVatRateInput,
  InvoiceListItemDto,
  InvoiceStatus,
} from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { formatVatRate, isDepositDeductionLine } from "./model";

// Composition d'un brouillon de facture (pur, sans React). Le serveur reste l'autorité sur les
// totaux : seul `estimateLineHt` (B-11) donne une estimation HT, en centimes entiers (T-6-12).

export interface FreeLineDraft {
  key: string;
  description: string;
  quantity: string;
  unitPrice: string;
  vatRate: number;
  // Vrai dès que l'utilisateur a choisi le taux ou que la ligne vient du serveur ; sinon elle suit le taux org (WR-02, D-22).
  vatTouched: boolean;
}

const VAT_RATE_VALUES = [0.2, 0.1, 0.055, 0.021, 0] as const;

// Le libellé est un getter : le taux est formaté dans la langue active à chaque lecture.
export const VAT_RATE_OPTIONS: ReadonlyArray<{ readonly value: number; readonly label: string }> = VAT_RATE_VALUES.map(
  (value) => ({
    value,
    get label() {
      return formatVatRate(String(value));
    },
  }),
);

export function selectionRequiredMessage(): string {
  return i18n.t("invoice:errors.selection_required");
}
const DEFAULT_VAT_RATE = 0.2;
const ZERO_AMOUNT_PATTERN = /^-?0+(\.0+)?$/;
const QUANTITY_PATTERN = /^\d+(\.\d{1,4})?$/;
const PRICE_PATTERN = /^\d+(\.\d{1,2})?$/;
const CENTS_PER_UNIT = 100;
const QUANTITY_SCALE = 10_000; // 4 décimales

function isZeroVatRegime(vatRegime: string | null | undefined): boolean {
  return vatRegime === "FRANCHISE" || vatRegime === "INTRACOM";
}

/** Franchise / intracom : pas de TVA ; sinon taux par défaut de l'org (20 % à défaut) — aligné sur le serveur. */
export function defaultVatRate(vatRegime: string | null, orgRate?: string): number {
  if (isZeroVatRegime(vatRegime)) return 0;
  return Number(orgRate ?? DEFAULT_VAT_RATE);
}

/** Sous-ensemble de l'identité légale utile au taux par défaut (typage structurel, pas d'import de l'entité legal). */
export interface OrgVatDefaults {
  vatRegime: string | null;
  defaultVatRate?: string;
}

/** Reçoit l'identité légale entière pour que l'appelant ne puisse pas omettre le taux org. */
export function orgDefaultVatRate(legal: OrgVatDefaults | null | undefined): number {
  return defaultVatRate(legal?.vatRegime ?? null, legal?.defaultVatRate);
}

/** "1,5" -> "1.5" ; l'API attend toujours un point décimal. */
export function toApiDecimal(v: string): string {
  return v.trim().replace(",", ".");
}

export type FreeLineErrors = Partial<Record<"description" | "quantity" | "unitPrice", string>>;

export function validateFreeLine(line: Pick<FreeLineDraft, "description" | "quantity" | "unitPrice">): FreeLineErrors {
  const errors: FreeLineErrors = {};
  if (line.description.trim() === "") errors.description = i18n.t("invoice:errors.description_required");
  const quantity = toApiDecimal(line.quantity);
  if (!QUANTITY_PATTERN.test(quantity) || Number(quantity) <= 0) errors.quantity = i18n.t("invoice:errors.quantity_invalid");
  if (!PRICE_PATTERN.test(toApiDecimal(line.unitPrice))) errors.unitPrice = i18n.t("invoice:errors.price_invalid");
  return errors;
}

export interface ComposeSelection {
  projectId: string | null;
  clientOrgId: string | null;
  includeBudget: boolean;
  timeEntryIds: string[];
  freeLines: FreeLineDraft[];
  depositRefs: DepositRef[];
  dueDate?: string | null;
}

export function hasSelection(sel: ComposeSelection): boolean {
  const budget = sel.projectId !== null && sel.includeBudget;
  return budget || sel.timeEntryIds.length > 0 || sel.freeLines.length > 0;
}

export function toFreeLineInputs(lines: readonly FreeLineDraft[]): InvoiceLineInput[] {
  return lines.map((l, position) => ({
    sourceType: "FREE",
    description: l.description.trim(),
    quantity: toApiDecimal(l.quantity),
    unitPrice: toApiDecimal(l.unitPrice),
    vatRate: l.vatRate,
    position,
  }));
}

/** Clé stable d'un acompte (type et identifiant) pour les cases touchées. */
export function depositRefKey(ref: DepositRef): string {
  return `${ref.kind}:${ref.id}`;
}

/** D-09 : une case d'acompte est cochée par défaut quand le budget est inclus. */
export function depositCheckedByDefault(includeBudget: boolean): boolean {
  return includeBudget;
}

/** D-09 : tant que la case n'a pas été touchée elle suit le budget, ensuite elle garde son choix. */
export function resolveDepositChecked(
  ref: DepositRef,
  includeBudget: boolean,
  touched: ReadonlyMap<string, boolean>,
): boolean {
  return touched.get(depositRefKey(ref)) ?? depositCheckedByDefault(includeBudget);
}

/** Corps exact du POST /invoices : budget tout ou rien (D-16), clés absentes si vides. */
export function buildCreateInvoiceInput(sel: ComposeSelection): CreateInvoiceInput {
  const input: CreateInvoiceInput = {};
  if (sel.projectId !== null) input.projectId = sel.projectId;
  if (sel.clientOrgId !== null) input.clientOrgId = sel.clientOrgId;
  if (sel.projectId !== null && sel.includeBudget) input.budgetLines = true;
  if (sel.timeEntryIds.length > 0) input.timeEntryIds = sel.timeEntryIds;
  if (sel.freeLines.length > 0) input.freeLines = toFreeLineInputs(sel.freeLines);
  if (sel.depositRefs.length > 0) input.depositRefs = sel.depositRefs;
  if (sel.dueDate) input.dueDate = sel.dueDate;
  return input;
}

/** D-03 : saisies sélectionnées mais absentes de la facture créée (déjà facturées entre-temps). */
export function countIgnoredTimeEntries(
  selectedIds: readonly string[],
  created: { lines: ReadonlyArray<{ timeEntryId: string | null }> },
): number {
  const billed = new Set(created.lines.map((l) => l.timeEntryId).filter((id): id is string => id !== null));
  return selectedIds.filter((id) => !billed.has(id)).length;
}

/** B-11 : HT estimé d'une ligne (quantité x PU), centimes entiers via BigInt, arrondi half-up. */
export function estimateLineHt(quantity: string, unitPrice: string): string | null {
  const q = toApiDecimal(quantity);
  const p = toApiDecimal(unitPrice);
  if (!QUANTITY_PATTERN.test(q) || !PRICE_PATTERN.test(p)) return null;
  const scaledQuantity = BigInt(Math.round(Number(q) * QUANTITY_SCALE));
  const cents = BigInt(Math.round(Number(p) * CENTS_PER_UNIT));
  const scale = BigInt(QUANTITY_SCALE);
  const totalCents = (scaledQuantity * cents + scale / BigInt(2)) / scale;
  const whole = totalCents / BigInt(CENTS_PER_UNIT);
  const frac = (totalCents % BigInt(CENTS_PER_UNIT)).toString().padStart(2, "0");
  return `${whole.toString()}.${frac}`;
}

export function sumMinutes(entries: ReadonlyArray<{ durationMinutes: number }>): number {
  return entries.reduce((total, e) => total + e.durationMinutes, 0);
}

// Décimal serveur ("100.0000") -> saisie éditable : zéros de fin retirés, `minDecimals` conservés.
function trimDecimal(value: string, minDecimals: number): string {
  const [whole, fraction = ""] = value.split(".");
  const trimmed = fraction.replace(/0+$/, "").padEnd(minDecimals, "0");
  return trimmed === "" ? whole : `${whole}.${trimmed}`;
}

/** Lignes FREE d'un brouillon -> état éditable de l'éditeur de lignes libres. */
export function freeLineDraftsFromInvoice(lines: readonly InvoiceLineDto[]): FreeLineDraft[] {
  return lines
    .filter((l) => l.sourceType === "FREE")
    .sort((a, b) => a.position - b.position)
    .map((l) => ({
      key: l.id,
      description: l.description,
      quantity: trimDecimal(l.quantity, 0),
      unitPrice: trimDecimal(l.unitPrice, 2),
      vatRate: Number(l.vatRate),
      vatTouched: true,
    }));
}

/** Égalité de contenu (clés ignorées) : sert à désactiver « Enregistrer » tant que rien n'a changé. */
export function freeLinesEqual(a: readonly FreeLineDraft[], b: readonly FreeLineDraft[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (l, i) =>
        l.description === b[i].description &&
        toApiDecimal(l.quantity) === toApiDecimal(b[i].quantity) &&
        toApiDecimal(l.unitPrice) === toApiDecimal(b[i].unitPrice) &&
        l.vatRate === b[i].vatRate,
    )
  );
}

/** D-09 : facture INVOICE du projet portant des lignes BUDGET, non avoirée, DRAFT/ISSUED/PAID. */
export function findBudgetInvoice(list: readonly InvoiceListItemDto[]): InvoiceListItemDto | null {
  return (
    list.find(
      (i) =>
        i.docType === "INVOICE" &&
        i.hasBudgetLines &&
        !i.hasCreditNote &&
        (i.status === "DRAFT" || i.status === "ISSUED" || i.status === "PAID"),
    ) ?? null
  );
}

/** D-05 : montant décimal serveur égal à zéro (chaîne, jamais Number). */
export function isZeroAmount(amount: string): boolean {
  return ZERO_AMOUNT_PATTERN.test(amount.trim());
}

export function countZeroAmountEntries(entries: ReadonlyArray<{ amountHt: string }>): number {
  return entries.filter((e) => isZeroAmount(e.amountHt)).length;
}

/** D-18 : le brouillon porte au moins une ancienne ligne BUDGET négative (antérieure aux reprises DEPOSIT). */
export function hasLegacyDeductionLines(lines: readonly InvoiceLineDto[], docType: InvoiceDocType): boolean {
  return lines.some((l) => l.sourceType === "BUDGET" && isDepositDeductionLine(l, docType));
}

/** D-11 : le brouillon porte au moins une ligne d'acompte déduit (reprise DEPOSIT ou ancienne ligne BUDGET). */
export function hasDepositDeductionLines(lines: readonly InvoiceLineDto[], docType: InvoiceDocType): boolean {
  return lines.some((l) => isDepositDeductionLine(l, docType));
}

/**
 * D-07 : taux éditable ligne par ligne. Miroir de la garde serveur (07-04) : brouillon de facture en
 * régime NORMAL, jamais une ligne de déduction ni FREE (éditée via freeLines), et aucune ligne BUDGET
 * quand le brouillon porte d'anciennes lignes BUDGET négatives (`hasLegacyDeductionLines`) : les reprises
 * DEPOSIT sont recalculées par le serveur, elles ne verrouillent pas le taux du budget.
 */
export function canEditLineVatRate(
  line: Pick<InvoiceLineDto, "sourceType" | "quantity">,
  docType: InvoiceDocType,
  status: InvoiceStatus,
  vatRegime: string | null,
  hasDeduction: boolean,
): boolean {
  if (docType !== "INVOICE" || status !== "DRAFT" || vatRegime !== "NORMAL") return false;
  if (line.sourceType === "FREE" || isDepositDeductionLine(line, docType)) return false;
  return !(line.sourceType === "BUDGET" && hasDeduction);
}

/**
 * D-20 : miroir côté lignes libres de la garde serveur (taux forcé à 0 hors NORMAL). Verrouillé aussi pendant
 * le chargement de l'identité légale (`undefined`) pour qu'aucun taux provisoire ne soit choisi.
 */
export function canEditFreeLineVatRate(legal: OrgVatDefaults | null | undefined): boolean {
  if (legal === undefined) return false;
  return !isZeroVatRegime(legal?.vatRegime ?? null);
}

export function legalIdentityUnavailableMessage(): string {
  return i18n.t("invoice:errors.legal_identity_unavailable");
}

/**
 * WR-02 : identité légale absente (chargement ou erreur) alors que des lignes libres existent -> le taux
 * provisoire (20 %) ne doit jamais être persisté ; l'envoi est bloqué.
 */
export function isFreeLineVatRateUnknown(
  legal: OrgVatDefaults | null | undefined,
  freeLines: readonly unknown[],
): boolean {
  return legal === undefined && freeLines.length > 0;
}

/** WR-02, D-22 : les lignes dont le TVA n'a pas été touchée suivent le taux org ; même référence si rien ne change. */
export function alignFreeLineVatRates(lines: FreeLineDraft[], defaultVat: number): FreeLineDraft[] {
  if (!lines.some((l) => !l.vatTouched && l.vatRate !== defaultVat)) return lines;
  return lines.map((l) => (!l.vatTouched && l.vatRate !== defaultVat ? { ...l, vatRate: defaultVat } : l));
}

/** Payload `lineVatRates` limité aux lignes dont le taux diffère de l'origine (comparaison de taux). */
export function changedLineVatRates(
  lines: readonly InvoiceLineDto[],
  edits: Readonly<Record<string, number>>,
): InvoiceLineVatRateInput[] {
  return lines.flatMap((l) => {
    const edited = edits[l.id];
    return edited !== undefined && edited !== Number(l.vatRate) ? [{ lineId: l.id, vatRate: edited }] : [];
  });
}
