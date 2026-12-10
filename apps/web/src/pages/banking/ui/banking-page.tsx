import { useEffect, useMemo, useState } from "react";
import { Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import { BANK_TRANSACTIONS_PAGE_SIZE, BankTransactionStatus } from "@nolvi/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { ForbiddenCard, PageError } from "@/shared/ui/page-states";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { toast } from "@/shared/ui/sonner";
import { TableContainer } from "@/shared/ui/table";
import { ApiError } from "@/shared/api/client";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import {
  useBankTransactions,
  useConfirmBankBatch,
  useConfirmBankTransaction,
  useIgnoreBankTransaction,
} from "@/entities/bank/api";
import {
  apiErrorMessage,
  batchIds,
  batchSummaryKey,
  EMPTY_SELECTION,
  confirmTarget,
  openInvoiceChoices,
  rowErrorsFrom,
  syncSelection,
  toggleSelection,
  type BankSelection,
  type ConfirmTarget,
  type InvoiceChoice,
} from "@/entities/bank/model";
import { useInvoices } from "@/entities/invoice/api";
import { BankImportDialog } from "@/features/bank-import/ui/bank-import-dialog";
import { BankBatchButton } from "./bank-batch-button";
import { BankTransactionsTable } from "./bank-transactions-table";

// Page /banking (couche `pages`) : relevé importé, crédits reçus et leur facture proposée. Les correspondances
// sûres sont pré-cochées. Le serveur reste l'autorité d'accès : un viewer reçoit un 403, affiché comme tel.

const SKELETON_ROWS = 5;
const TODO = "TODO";

type StatusFilter = typeof TODO | BankTransactionStatus;

const FILTER_OPTIONS: readonly { value: StatusFilter; labelKey: string }[] = [
  { value: TODO, labelKey: "banking:filter.todo" },
  { value: BankTransactionStatus.SUGGESTED, labelKey: "banking:filter.suggested" },
  { value: BankTransactionStatus.UNMATCHED, labelKey: "banking:filter.unmatched" },
  { value: BankTransactionStatus.CONFIRMED, labelKey: "banking:filter.confirmed" },
  { value: BankTransactionStatus.IGNORED, labelKey: "banking:filter.ignored" },
];


function withoutKey(errors: Readonly<Record<string, string>>, id: string): Record<string, string> {
  const next = { ...errors };
  delete next[id];
  return next;
}

// Charge les factures ouvertes seulement une fois un sélecteur de facture ouvert : monté à la demande,
// il remonte ses choix à la page (la liste des factures est partagée avec le reste de l'application).
function OpenInvoicesLoader({ onLoaded }: { onLoaded: (choices: InvoiceChoice[]) => void }) {
  const { data } = useInvoices();
  useEffect(() => {
    if (data) onLoaded(openInvoiceChoices(data));
  }, [data, onLoaded]);
  return null;
}

export function BankingPage() {
  const { t } = useTranslation();
  const { isOwner } = useIsOwner();
  const [filter, setFilter] = useState<StatusFilter>(TODO);
  const [page, setPage] = useState(1);
  const [importOpen, setImportOpen] = useState(false);
  const [selection, setSelection] = useState<BankSelection>(EMPTY_SELECTION);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const [batchDialogOpen, setBatchDialogOpen] = useState(false);
  const [chooserOpened, setChooserOpened] = useState(false);
  // null tant que les factures ne sont pas arrivées : le sélecteur affiche alors un chargement.
  const [invoiceChoices, setInvoiceChoices] = useState<InvoiceChoice[] | null>(null);
  const [chosenInvoices, setChosenInvoices] = useState<Readonly<Record<string, string>>>({});
  const [confirmPending, setConfirmPending] = useState<ConfirmTarget | null>(null);
  const confirmOne = useConfirmBankTransaction();
  const ignoreOne = useIgnoreBankTransaction();
  const confirmBatch = useConfirmBankBatch();
  const { data, isPending, isError, error, refetch } = useBankTransactions({
    status: filter === TODO ? undefined : filter,
    page,
  });

  const items = useMemo(() => data?.items ?? [], [data]);

  // Chaque nouvelle liste pré-coche les correspondances sûres encore intouchées ; les choix du propriétaire restent.
  useEffect(() => {
    setSelection((current) => syncSelection(current, items));
  }, [items]);

  const ids = useMemo(() => batchIds(selection.checked, items), [selection, items]);

  const setPending = (targets: readonly string[], pending: boolean) =>
    setPendingIds((current) => {
      const next = new Set(current);
      for (const id of targets) {
        if (pending) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  // Une action sur un seul crédit : refus du serveur affiché sous la ligne et en toast. Le toast reste visible quand la
  // ligne disparaît au rechargement (crédit décidé entre-temps dans un autre onglet : 409). Renvoie vrai si l'action a abouti.
  const runRowAction = async (id: string, action: () => Promise<unknown>, successMessage: string): Promise<boolean> => {
    setPending([id], true);
    setRowErrors((current) => withoutKey(current, id));
    try {
      await action();
      toast.success(successMessage);
      return true;
    } catch (error) {
      const message = apiErrorMessage(error) ?? t("banking:table.action_failed");
      setRowErrors((current) => ({ ...current, [id]: message }));
      toast.error(message);
      return false;
    } finally {
      setPending([id], false);
    }
  };

  const handleConfirm = async (target: ConfirmTarget) => {
    setConfirmPending(null);
    const confirmed = await runRowAction(
      target.id,
      () => confirmOne.mutateAsync({ id: target.id, invoiceId: target.invoiceId }),
      t("banking:table.confirmed_toast"),
    );
    // Le choix de l'owner survit à un refus (409...) : il peut relire le motif sans re-choisir la facture.
    if (confirmed) setChosenInvoices((current) => withoutKey(current, target.id));
  };

  // La confirmation nomme la facture : sans facture connue (liste pas encore chargée), rien n'est envoyé.
  const requestConfirm = (id: string) => {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) return;
    const target = confirmTarget(item, chosenInvoices[id], invoiceChoices);
    // La facture choisie a quitté la liste des factures ouvertes (payée entre-temps) : on le dit au lieu de ne rien faire.
    if (target === null && chosenInvoices[id] !== undefined) {
      setChosenInvoices((current) => withoutKey(current, id));
      setRowErrors((current) => ({ ...current, [id]: t("banking:table.chosen_invoice_gone") }));
      return;
    }
    setConfirmPending(target);
  };

  const handleIgnore = (id: string) =>
    runRowAction(id, () => ignoreOne.mutateAsync(id), t("banking:table.ignored_toast"));

  const handleBatch = async () => {
    setBatchDialogOpen(false);
    if (ids.length === 0) return;
    setPending(ids, true);
    setRowErrors({});
    try {
      const result = await confirmBatch.mutateAsync({ ids });
      setRowErrors(rowErrorsFrom(result));
      const message = t(batchSummaryKey(result), {
        count: result.confirmed,
        confirmed: result.confirmed,
        failed: result.failed,
      });
      if (result.failed === 0) toast.success(message);
      else toast.warning(message);
    } catch (error) {
      toast.error(apiErrorMessage(error) ?? t("banking:table.action_failed"));
    } finally {
      setPending(ids, false);
    }
  };

  const pageCount = data ? Math.max(1, Math.ceil(data.total / (data.pageSize || BANK_TRANSACTIONS_PAGE_SIZE))) : 1;
  const forbidden = isError && error instanceof ApiError && error.status === 403;

  const changeFilter = (value: string) => {
    setFilter(value as StatusFilter);
    setPage(1);
    setRowErrors({});
  };

  return (
    <div>
      <header className="mb-8 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("banking:page.title")}</h1>
          <p className="mt-1 text-sm text-slate-500">{t("banking:page.subtitle")}</p>
        </div>
        {isOwner && (
          <Button onClick={() => setImportOpen(true)}>
            <Upload className="mr-1 h-4 w-4" />
            {t("banking:page.import_button")}
          </Button>
        )}
      </header>

      {forbidden ? (
        <ForbiddenCard heading={t("banking:page.forbidden")} body={t("banking:page.forbidden_body")} />
      ) : (
        <>
          <div className="mb-4 flex items-end justify-between gap-4">
            <div className="flex w-56 flex-col gap-1.5">
              <label htmlFor="bank-filter-status" className="text-sm font-medium text-slate-700">
                {t("banking:filter.label")}
              </label>
              <Select value={filter} onValueChange={changeFilter}>
                <SelectTrigger id="bank-filter-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FILTER_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {isOwner && (
              <BankBatchButton
                count={ids.length}
                pending={confirmBatch.isPending}
                onClick={() => setBatchDialogOpen(true)}
              />
            )}
          </div>

          <TableContainer>
            {isPending ? (
              <div>
                {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
                  <Skeleton key={i} className="h-11 w-full" />
                ))}
              </div>
            ) : isError ? (
              <PageError
                heading={t("banking:page.load_error")}
                retryLabel={t("banking:page.retry_load")}
                onRetry={() => refetch()}
              />
            ) : (
              <BankTransactionsTable
                items={items}
                selection={selection.checked}
                chosenInvoices={chosenInvoices}
                neverImported={data?.statementUpTo === null && data.total === 0}
                onImport={() => setImportOpen(true)}
                canAct={isOwner}
                pendingIds={pendingIds}
                rowErrors={rowErrors}
                invoiceChoices={invoiceChoices}
                onToggle={(id) => setSelection((current) => toggleSelection(current, id))}
                onConfirm={requestConfirm}
                onIgnore={(id) => void handleIgnore(id)}
                onChooseInvoice={(id, invoiceId) => setChosenInvoices((current) => ({ ...current, [id]: invoiceId }))}
                onChooserOpen={() => setChooserOpened(true)}
              />
            )}
          </TableContainer>

          {pageCount > 1 && (
            <nav className="mt-4 flex items-center justify-end gap-3" aria-label={t("banking:page.pagination_label")}>
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {t("banking:page.previous")}
              </Button>
              <span className="text-xs text-slate-500">{t("banking:page.page_of", { page, total: pageCount })}</span>
              <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
                {t("banking:page.next")}
              </Button>
            </nav>
          )}
        </>
      )}

      {isOwner && <BankImportDialog open={importOpen} onOpenChange={setImportOpen} />}
      {isOwner && chooserOpened && <OpenInvoicesLoader onLoaded={setInvoiceChoices} />}

      {/* Un crédit seul passe aussi par une confirmation (comme le marquage payé manuel) : la facture est nommée. */}
      <AlertDialog open={confirmPending !== null} onOpenChange={(open) => !open && setConfirmPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("banking:confirm.title", { invoice: confirmPending?.invoiceNumber })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("banking:confirm.body", { invoice: confirmPending?.invoiceNumber, amount: confirmPending?.amount })}
              {confirmPending?.total ? ` ${t("banking:confirm.total", { total: confirmPending.total })}` : null}
              {confirmPending?.gap ? ` ${t("banking:confirm.gap", { gap: confirmPending.gap })}` : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("banking:confirm.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirmPending && void handleConfirm(confirmPending)}>
              {t("banking:confirm.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Deux clics voulus : un lot marque plusieurs factures payées, sans retour possible. */}
      <AlertDialog open={batchDialogOpen} onOpenChange={setBatchDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("banking:batch.confirm_title", { count: ids.length })}</AlertDialogTitle>
            <AlertDialogDescription>{t("banking:batch.confirm_body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("banking:batch.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleBatch()}>{t("banking:batch.confirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
