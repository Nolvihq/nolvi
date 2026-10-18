import type { CreateInvoiceInput, InvoiceLineDto, InvoiceLineInput } from "@kessel/shared";

// Composition d'un brouillon de facture (pur, sans React). Le serveur reste l'autorité sur les
// totaux : seul `estimateLineHt` (B-11) donne une estimation HT, en centimes entiers (T-6-12).

export interface FreeLineDraft {
  key: string;
  description: string;
  quantity: string;
  unitPrice: string;
  vatRate: number;
}

export const VAT_RATE_OPTIONS = [
  { value: 0.2, label: "20 %" },
  { value: 0.1, label: "10 %" },
  { value: 0.055, label: "5,5 %" },
  { value: 0.021, label: "2,1 %" },
  { value: 0, label: "0 %" },
] as const;

export const SELECTION_REQUIRED_MESSAGE = "Sélectionnez au moins une ligne, une saisie ou ajoutez une ligne libre.";

const DESCRIPTION_REQUIRED = "Description requise.";
const QUANTITY_INVALID = "Quantité invalide.";
const PRICE_INVALID = "Prix invalide.";
const DEFAULT_VAT_RATE = 0.2;
const QUANTITY_PATTERN = /^\d+(\.\d{1,4})?$/;
const PRICE_PATTERN = /^\d+(\.\d{1,2})?$/;
const CENTS_PER_UNIT = 100;
const QUANTITY_SCALE = 10_000; // 4 décimales

/** Franchise en base : pas de TVA ; sinon 20 % par défaut. */
export function defaultVatRate(vatRegime: string | null): number {
  return vatRegime === "FRANCHISE" ? 0 : DEFAULT_VAT_RATE;
}

/** "1,5" -> "1.5" ; l'API attend toujours un point décimal. */
export function toApiDecimal(v: string): string {
  return v.trim().replace(",", ".");
}

export type FreeLineErrors = Partial<Record<"description" | "quantity" | "unitPrice", string>>;

export function validateFreeLine(line: Pick<FreeLineDraft, "description" | "quantity" | "unitPrice">): FreeLineErrors {
  const errors: FreeLineErrors = {};
  if (line.description.trim() === "") errors.description = DESCRIPTION_REQUIRED;
  const quantity = toApiDecimal(line.quantity);
  if (!QUANTITY_PATTERN.test(quantity) || Number(quantity) <= 0) errors.quantity = QUANTITY_INVALID;
  if (!PRICE_PATTERN.test(toApiDecimal(line.unitPrice))) errors.unitPrice = PRICE_INVALID;
  return errors;
}

export interface ComposeSelection {
  projectId: string | null;
  clientOrgId: string | null;
  includeBudget: boolean;
  timeEntryIds: string[];
  freeLines: FreeLineDraft[];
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

/** Corps exact du POST /invoices : budget tout ou rien (D-16), clés absentes si vides. */
export function buildCreateInvoiceInput(sel: ComposeSelection): CreateInvoiceInput {
  const input: CreateInvoiceInput = {};
  if (sel.projectId !== null) input.projectId = sel.projectId;
  if (sel.clientOrgId !== null) input.clientOrgId = sel.clientOrgId;
  if (sel.projectId !== null && sel.includeBudget) input.budgetLines = true;
  if (sel.timeEntryIds.length > 0) input.timeEntryIds = sel.timeEntryIds;
  if (sel.freeLines.length > 0) input.freeLines = toFreeLineInputs(sel.freeLines);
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
