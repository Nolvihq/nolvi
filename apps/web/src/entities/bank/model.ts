import {
  BANK_CONFIRM_BATCH_MAX,
  fromCents,
  toCents,
  type BankConfirmBatchResultDto,
  BankMatchKind,
  BankTransactionStatus,
  type BankTransactionDto,
  type InvoiceListItemDto,
} from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import { EM_DASH, formatNumber } from "@/shared/lib/format";

// Aides pures de l'écran Banque (testées sans DOM). Les clés de traduction sont des littéraux, résolues à l'affichage.

/** Un crédit est pré-coché quand sa correspondance est sûre et qu'il est encore validable. */
function isSafeConfirmable(item: BankTransactionDto): boolean {
  return (
    item.status === BankTransactionStatus.SUGGESTED &&
    item.matchKind === BankMatchKind.SAFE &&
    item.confirmable
  );
}

/**
 * Cases cochées du lot et crédits que le propriétaire a déjà touchés. Un crédit touché garde son choix
 * à travers les rechargements ; seuls les autres sont pré-cochés quand leur correspondance est sûre.
 */
export interface BankSelection {
  checked: ReadonlySet<string>;
  touched: ReadonlySet<string>;
}

export const EMPTY_SELECTION: BankSelection = { checked: new Set(), touched: new Set() };

/** Rapproche la sélection d'une liste rechargée : retire les crédits disparus, pré-coche les sûrs non touchés. */
export function syncSelection(selection: BankSelection, items: readonly BankTransactionDto[]): BankSelection {
  const present = new Set(items.map((item) => item.id));
  const touched = new Set([...selection.touched].filter((id) => present.has(id)));
  const checked = new Set([...selection.checked].filter((id) => present.has(id)));
  for (const item of items) {
    if (!touched.has(item.id) && isSafeConfirmable(item)) checked.add(item.id);
  }
  return { checked, touched };
}

export function toggleSelection(selection: BankSelection, id: string): BankSelection {
  const checked = new Set(selection.checked);
  if (checked.has(id)) checked.delete(id);
  else checked.add(id);
  return { checked, touched: new Set(selection.touched).add(id) };
}

/** Identifiants envoyés au lot : seulement ceux encore sûrs et validables dans la liste rechargée, 50 au plus. */
export function batchIds(selection: ReadonlySet<string>, items: readonly BankTransactionDto[]): string[] {
  return items
    .filter((item) => selection.has(item.id) && isSafeConfirmable(item))
    .map((item) => item.id)
    .slice(0, BANK_CONFIRM_BATCH_MAX);
}

/** Écart signé en devise ("-0.16" donne "-0,16 €" en français), formaté à l'appel dans la langue active. */
export function formatGap(gap: string | null, currency: string): string | null {
  if (gap === null) return null;
  const value = Number(gap);
  if (Number.isNaN(value)) return null;
  return formatNumber(value, { style: "currency", currency, signDisplay: "always" });
}

export function statusLabelKey(status: BankTransactionStatus): string {
  switch (status) {
    case BankTransactionStatus.UNMATCHED:
      return "banking:status.unmatched";
    case BankTransactionStatus.SUGGESTED:
      return "banking:status.suggested";
    case BankTransactionStatus.CONFIRMED:
      return "banking:status.confirmed";
    case BankTransactionStatus.IGNORED:
      return "banking:status.ignored";
  }
}

export function matchLabelKey(kind: BankMatchKind): string {
  switch (kind) {
    case BankMatchKind.SAFE:
      return "banking:match.safe";
    case BankMatchKind.REVIEW:
      return "banking:match.review";
  }
}

export interface InvoiceChoice {
  id: string;
  invoiceNumber: string;
  clientName: string | null;
  ttcTotal: string | null;
  currency: string;
}

/** Factures que le propriétaire peut associer à un crédit : émises, non payées, sans avoir, numérotées. */
export function openInvoiceChoices(invoices: readonly InvoiceListItemDto[]): InvoiceChoice[] {
  const choices: InvoiceChoice[] = [];
  for (const invoice of invoices) {
    if (invoice.docType !== "INVOICE" || invoice.status !== "ISSUED" || invoice.hasCreditNote) continue;
    if (invoice.invoiceNumber === null) continue;
    choices.push({
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      clientName: invoice.clientName,
      ttcTotal: invoice.ttcTotal,
      currency: invoice.currency,
    });
  }
  return choices.sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber, "en", { numeric: true }));
}

/** Factures offertes pour un crédit : même devise seulement (le serveur refuse un écart de devise). */
export function choicesForCurrency(choices: readonly InvoiceChoice[], currency: string): InvoiceChoice[] {
  return choices.filter((choice) => choice.currency === currency);
}

/** Libellé d'une facture dans le sélecteur : numéro, client et total dans la devise de la facture. */
export function choiceLabel(choice: InvoiceChoice): string {
  const total = choice.ttcTotal === null ? EM_DASH : formatAmount(choice.ttcTotal, choice.currency);
  return `${choice.invoiceNumber} · ${choice.clientName ?? EM_DASH} · ${total}`;
}

export interface ConfirmTarget {
  id: string;
  /** Toujours la facture nommée dans le dialogue : le serveur paie celle-là, jamais une proposition changée depuis. */
  invoiceId: string;
  invoiceNumber: string;
  amount: string;
  /** Total TTC de la facture, formaté ; null si la facture n'en a pas. */
  total: string | null;
  /** Écart signé virement moins facture, formaté ; null si le virement égale le total ou si le total est inconnu. */
  gap: string | null;
}

// Total et écart signé (virement moins facture) à montrer avant l'action irréversible : la facture est payée en
// entier quel que soit l'écart, c'est le seul chiffre qui dit à l'owner qu'il s'agit d'un paiement partiel.
function totalAndGap(item: BankTransactionDto, invoiceTotal: string | null): Pick<ConfirmTarget, "total" | "gap"> {
  if (invoiceTotal === null) return { total: null, gap: null };
  const gapCents = toCents(item.amount) - toCents(invoiceTotal);
  return {
    total: formatAmount(invoiceTotal, item.currency),
    gap: gapCents === 0 ? null : formatGap(fromCents(gapCents).toFixed(2), item.currency),
  };
}

/** Ce que la confirmation doit nommer : la facture choisie, sinon la proposée. Null si aucune n'est connue. */
export function confirmTarget(
  item: BankTransactionDto,
  chosenInvoiceId: string | undefined,
  choices: readonly InvoiceChoice[] | null,
): ConfirmTarget | null {
  const amount = formatAmount(item.amount, item.currency);
  if (chosenInvoiceId !== undefined) {
    const chosen = choices?.find((choice) => choice.id === chosenInvoiceId);
    if (!chosen) return null;
    return {
      id: item.id,
      invoiceId: chosen.id,
      invoiceNumber: chosen.invoiceNumber,
      amount,
      ...totalAndGap(item, chosen.ttcTotal),
    };
  }
  const proposed = item.invoice;
  if (!proposed?.invoiceNumber) return null;
  return {
    id: item.id,
    invoiceId: proposed.id,
    invoiceNumber: proposed.invoiceNumber,
    amount,
    ...totalAndGap(item, proposed.ttcTotal),
  };
}

/** Message d'une erreur d'API, déjà traduit par le serveur dans la langue de la requête. Null si absent. */
export function apiErrorMessage(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body;
  if (typeof body !== "object" || body === null) return null;
  const message = (body as { message?: unknown }).message;
  return typeof message === "string" && message.length > 0 ? message : null;
}

/** Montant d'un crédit dans sa devise, formaté à l'appel dans la langue active. */
export function formatAmount(amount: string, currency: string): string {
  const value = Number(amount);
  if (Number.isNaN(value)) return amount;
  return formatNumber(value, { style: "currency", currency });
}

/** Clé du message de fin de lot : complet, ou partiel dès qu'un crédit est refusé. */
export function batchSummaryKey(result: BankConfirmBatchResultDto): string {
  return result.failed === 0 ? "banking:batch.done" : "banking:batch.partial";
}

/** Refus d'un lot par crédit : identifiant vers le message déjà traduit par le serveur. Les succès sont absents. */
export function rowErrorsFrom(result: BankConfirmBatchResultDto): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const item of result.results) {
    if (!item.ok) errors[item.id] = item.message;
  }
  return errors;
}
