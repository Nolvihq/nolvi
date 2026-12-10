import { useEffect, useMemo, useState } from "react";
import { Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import { BANK_TRANSACTIONS_PAGE_SIZE, BankTransactionStatus } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { ForbiddenCard, PageError } from "@/shared/ui/page-states";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { TableContainer } from "@/shared/ui/table";
import { ApiError } from "@/shared/api/client";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useBankTransactions } from "@/entities/bank/api";
import { initialSelection, toggleSelection } from "@/entities/bank/model";
import { BankImportDialog } from "@/features/bank-import/ui/bank-import-dialog";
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

const NO_ERRORS: Readonly<Record<string, string>> = {};

export function BankingPage() {
  const { t } = useTranslation();
  const { isOwner } = useIsOwner();
  const [filter, setFilter] = useState<StatusFilter>(TODO);
  const [page, setPage] = useState(1);
  const [importOpen, setImportOpen] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const { data, isPending, isError, error, refetch } = useBankTransactions({
    status: filter === TODO ? undefined : filter,
    page,
  });

  const items = useMemo(() => data?.items ?? [], [data]);

  // La sélection repart des correspondances sûres à chaque nouvelle liste (changement de page, rechargement).
  useEffect(() => {
    setSelection(initialSelection(items));
  }, [items]);

  // Les actions sont branchées à l'étape suivante : toutes les lignes restent désactivées.
  const pendingIds = useMemo(() => new Set(items.map((item) => item.id)), [items]);

  const pageCount = data ? Math.max(1, Math.ceil(data.total / (data.pageSize || BANK_TRANSACTIONS_PAGE_SIZE))) : 1;
  const forbidden = isError && error instanceof ApiError && error.status === 403;

  const changeFilter = (value: string) => {
    setFilter(value as StatusFilter);
    setPage(1);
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
          <div className="mb-4 flex w-56 flex-col gap-1.5">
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
                selection={selection}
                canAct={isOwner}
                pendingIds={pendingIds}
                rowErrors={NO_ERRORS}
                invoiceChoices={[]}
                onToggle={(id) => setSelection((current) => toggleSelection(current, id))}
                onConfirm={() => undefined}
                onIgnore={() => undefined}
                onChooseInvoice={() => undefined}
                onChooserOpen={() => undefined}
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
    </div>
  );
}
