import {
  BANK_CONFIRM_BATCH_MAX,
  type BankConfirmBatchResultDto,
  BankMatchKind,
  BankTransactionStatus,
  type BankTransactionDto,
  type InvoiceListItemDto,
} from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import { formatNumber } from "@/shared/lib/format";

// Aides pures de l'écran Banque (testées sans DOM). Les clés de traduction sont des littéraux, résolues à l'affichage.

/** Un crédit est pré-coché quand sa correspondance est sûre et qu'il est encore validable. */
function isSafeConfirmable(item: BankTransactionDto): boolean {
  return (
    item.status === BankTransactionStatus.SUGGESTED &&
    item.matchKind === BankMatchKind.SAFE &&
    item.confirmable
  );
}

export function initialSelection(items: readonly BankTransactionDto[]): ReadonlySet<string> {
  return new Set(items.filter(isSafeConfirmable).map((item) => item.id));
}

export function toggleSelection(selection: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(selection);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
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
    });
  }
  return choices.sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber, "en", { numeric: true }));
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
