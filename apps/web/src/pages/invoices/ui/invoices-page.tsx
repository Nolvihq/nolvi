import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Plus, ReceiptText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { InvoiceListItemDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { PageError } from "@/shared/ui/page-states";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { EM_DASH, formatDate, formatEur } from "@/shared/lib/format";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { useClientOrgs } from "@/entities/client-org/api";
import { useTransmissionAutoRefresh } from "@/entities/einvoicing/transmission-api";
import { useInvoices } from "@/entities/invoice/api";
import {
  DEFAULT_FILTERS,
  DEFAULT_SORT,
  PAGE_SIZE,
  filterInvoices,
  filtersToParams,
  paginate,
  parseFilters,
  sortInvoices,
  type InvoiceListFilters as Filters,
  type InvoiceSort,
} from "@/entities/invoice/list";
import { deriveInvoiceDisplayStatus } from "@/entities/invoice/model";
import { FACTURX_STATUS_META, INVOICE_STATUS_META } from "@/entities/invoice/status";
import { InvoiceListFilters } from "./invoice-list-filters";
import { InvoiceNewDialog } from "./invoice-new-dialog";
import { TransmissionCell, TransmissionHead } from "./transmission-cell";

// Page /invoices (couche `pages`) : liste des factures de l'org (INVUI-01). Filtres + page dans l'URL
// (B-02), tri Échéance / Total TTC, pagination client de 25. Le serveur reste l'autorité d'accès.

const SKELETON_ROWS = 5;
const ISO_DAY_LENGTH = 10;

type SortableKey = Exclude<InvoiceSort["key"], "createdAt">;

function formatDay(iso: string | null): string {
  return iso === null ? EM_DASH : formatDate(iso.slice(0, ISO_DAY_LENGTH));
}

function isFacturxStatus(value: string | null): value is keyof typeof FACTURX_STATUS_META {
  return value !== null && value in FACTURX_STATUS_META;
}

export function InvoicesPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { isViewer } = useActiveRole();
  const { data: invoices, isPending, isError, refetch } = useInvoices();
  const { data: clients = [] } = useClientOrgs();
  const [sort, setSort] = useState<InvoiceSort>(DEFAULT_SORT);
  const [dialogOpen, setDialogOpen] = useState(false);

  const { filters, page } = useMemo(() => parseFilters(searchParams), [searchParams]);

  const filtered = useMemo(
    () => (invoices ? sortInvoices(filterInvoices(invoices, filters), sort) : []),
    [invoices, filters, sort],
  );
  const paged = paginate(filtered, page, PAGE_SIZE);

  const updateFilters = (next: Filters) => setSearchParams(filtersToParams(next, 1), { replace: true });
  const goToPage = (target: number) => setSearchParams(filtersToParams(filters, target), { replace: true });
  const resetFilters = () => setSearchParams(filtersToParams(DEFAULT_FILTERS, 1), { replace: true });

  const toggleSort = (key: SortableKey) =>
    setSort((current) =>
      current.key === key ? { key, dir: current.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" },
    );

  const hasInvoices = (invoices?.length ?? 0) > 0;
  // A-12 : colonne Transmission seulement si une facture de la liste en a une ; rafraîchie seule tant qu'une est en cours.
  const showTransmission = invoices?.some((i) => i.transmission) ?? false;
  useTransmissionAutoRefresh(invoices?.map((i) => i.transmission) ?? []);

  return (
    <div>
      <header className="mb-8 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("invoice-list:page.title")}</h1>
        {!isViewer && (
          <Button onClick={() => setDialogOpen(true)}>
            <Plus className="mr-1 h-4 w-4" />
            {t("invoice-list:page.new_invoice")}
          </Button>
        )}
      </header>

      {hasInvoices && <InvoiceListFilters filters={filters} clients={clients} onChange={updateFilters} />}

      <TableContainer>
        {isPending ? (
          <LoadingState />
        ) : isError ? (
          <PageError
            heading={t("invoice-list:page.load_error")}
            retryLabel={t("invoice-list:page.retry_load")}
            onRetry={() => refetch()}
          />
        ) : !hasInvoices ? (
          <EmptyState canCreate={!isViewer} onCreate={() => setDialogOpen(true)} />
        ) : filtered.length === 0 ? (
          <FilteredEmptyState onReset={resetFilters} />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t("invoice-list:columns.number")}</TableHead>
                  <TableHead scope="col">{t("invoice-list:columns.client")}</TableHead>
                  <TableHead scope="col">{t("invoice-list:columns.project")}</TableHead>
                  <TableHead scope="col">{t("invoice-list:columns.issue_date")}</TableHead>
                  <SortableHead label={t("invoice-list:columns.due_date")} sortKey="dueDate" sort={sort} onToggle={toggleSort} />
                  <SortableHead label={t("invoice-list:columns.total_incl_vat")} sortKey="ttcTotal" sort={sort} onToggle={toggleSort} alignRight />
                  <TableHead scope="col">{t("invoice-list:columns.status")}</TableHead>
                  <TableHead scope="col">{t("invoice-list:columns.facturx")}</TableHead>
                  {showTransmission && <TransmissionHead />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {paged.items.map((invoice) => (
                  <InvoiceRow key={invoice.id} invoice={invoice} showTransmission={showTransmission} />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </TableContainer>

      {paged.pageCount > 1 && (
        <nav className="mt-4 flex items-center justify-end gap-3" aria-label={t("invoice-list:page.pagination_label")}>
          <Button variant="outline" size="sm" disabled={paged.page <= 1} onClick={() => goToPage(paged.page - 1)}>
            {t("invoice-list:page.previous")}
          </Button>
          <span className="text-xs text-slate-500">
            {t("invoice-list:page.page_of", { page: paged.page, total: paged.pageCount })}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={paged.page >= paged.pageCount}
            onClick={() => goToPage(paged.page + 1)}
          >
            {t("invoice-list:page.next")}
          </Button>
        </nav>
      )}

      <InvoiceNewDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  );
}

interface SortableHeadProps {
  label: string;
  sortKey: SortableKey;
  sort: InvoiceSort;
  onToggle: (key: SortableKey) => void;
  alignRight?: boolean;
}

function SortableHead({ label, sortKey, sort, onToggle, alignRight }: SortableHeadProps) {
  const active = sort.key === sortKey;
  const ariaSort = active ? (sort.dir === "asc" ? "ascending" : "descending") : "none";
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead scope="col" aria-sort={ariaSort} className={alignRight ? "text-right" : undefined}>
      <button
        type="button"
        onClick={() => onToggle(sortKey)}
        className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-slate-900"
      >
        {label}
        <Icon className="h-3 w-3" />
      </button>
    </TableHead>
  );
}

function InvoiceRow({ invoice, showTransmission }: { invoice: InvoiceListItemDto; showTransmission: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const display = deriveInvoiceDisplayStatus(invoice);
  const statusMeta = INVOICE_STATUS_META[display];
  const facturx = isFacturxStatus(invoice.facturxStatus) ? FACTURX_STATUS_META[invoice.facturxStatus] : null;

  return (
    <TableRow className="h-11 cursor-pointer hover:bg-slate-50" onClick={() => navigate(`/invoices/${invoice.id}`)}>
      <TableCell className="font-medium">
        <div className="flex items-center gap-2">
          {invoice.invoiceNumber === null ? (
            <span className="text-slate-400">{EM_DASH}</span>
          ) : (
            <Link
              to={`/invoices/${invoice.id}`}
              onClick={(e) => e.stopPropagation()}
              className="whitespace-nowrap hover:underline"
            >
              {invoice.invoiceNumber}
            </Link>
          )}
          {invoice.isDeposit && invoice.docType !== "CREDIT_NOTE" && (
            <Badge className="shrink-0 bg-slate-100 text-slate-700">{t("invoice-list:row.deposit_badge")}</Badge>
          )}
        </div>
      </TableCell>
      <TableCell>{invoice.clientName ?? EM_DASH}</TableCell>
      <TableCell>{invoice.projectTitle ?? EM_DASH}</TableCell>
      <TableCell className="text-slate-500">{formatDay(invoice.issuedAt)}</TableCell>
      <TableCell className={display === "OVERDUE" ? "text-red-600" : "text-slate-500"}>
        {formatDay(invoice.dueDate)}
      </TableCell>
      <TableCell className="text-right font-semibold tabular-nums">{formatEur(invoice.ttcTotal)}</TableCell>
      <TableCell>
        <Badge className={statusMeta.badge}>{statusMeta.label}</Badge>
      </TableCell>
      <TableCell>
        {facturx ? <Badge className={facturx.badge}>{facturx.label}</Badge> : <span className="text-slate-400">{EM_DASH}</span>}
      </TableCell>
      {showTransmission && <TransmissionCell transmission={invoice.transmission} />}
    </TableRow>
  );
}

function LoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <Skeleton key={i} className="h-11 w-full" />
      ))}
    </div>
  );
}

function EmptyState({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <ReceiptText className="h-10 w-10 text-slate-300" />
      <h2 className="text-base font-semibold text-slate-900">{t("invoice-list:empty.title")}</h2>
      <p className="max-w-sm text-sm text-slate-500">
        {t("invoice-list:empty.body")}
      </p>
      {canCreate && (
        <Button onClick={onCreate} className="mt-1">
          {t("invoice-list:empty.create")}
        </Button>
      )}
    </div>
  );
}

function FilteredEmptyState({ onReset }: { onReset: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <h2 className="text-base font-semibold text-slate-900">{t("invoice-list:filtered_empty.title")}</h2>
      <p className="max-w-sm text-sm text-slate-500">{t("invoice-list:filtered_empty.body")}</p>
      <Button variant="ghost" onClick={onReset} className="mt-1">
        {t("invoice-list:filtered_empty.reset")}
      </Button>
    </div>
  );
}
