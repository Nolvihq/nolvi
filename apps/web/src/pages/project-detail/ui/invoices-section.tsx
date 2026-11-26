import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from "@/shared/ui/table";
import { EM_DASH, formatEur } from "@/shared/lib/format-eur";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { useInvoices } from "@/entities/invoice/api";
import { deriveInvoiceDisplayStatus } from "@/entities/invoice/model";
import { INVOICE_STATUS_META } from "@/entities/invoice/status";

// Section « Factures » de la fiche projet (D-14) : factures du projet + entrée « Facturer ce projet ».

interface InvoicesSectionProps {
  projectId: string;
  clientOrgId: string | null;
}

const SKELETON_ROWS = 2;

export function InvoicesSection({ projectId, clientOrgId }: InvoicesSectionProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isViewer } = useActiveRole();
  const { data: invoices, isPending, isError, refetch } = useInvoices({ projectId });

  const startInvoice = () => {
    const params = new URLSearchParams({ projectId });
    // B-08 : un projet sans client reste facturable, le client se choisit à la composition.
    if (clientOrgId) params.set("clientOrgId", clientOrgId);
    navigate(`/invoices/new?${params.toString()}`);
  };

  return (
    <section className="mb-6">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">{t("projects:detail.invoices.title")}</h2>
        {!isViewer && (
          <Button variant="outline" size="sm" onClick={startInvoice}>
            <Plus className="mr-1 h-4 w-4" />
            {t("projects:detail.invoices.create")}
          </Button>
        )}
      </div>

      {isPending ? (
        <TableContainer>
          {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </TableContainer>
      ) : isError ? (
        <div className="flex items-center gap-2">
          <p className="text-sm text-red-600">{t("projects:detail.invoices.load_error")}</p>
          <Button variant="ghost" size="sm" onClick={() => refetch()}>
            {t("common:actions.retry")}
          </Button>
        </div>
      ) : invoices.length === 0 ? (
        <p className="text-sm text-slate-500">{t("projects:detail.invoices.empty")}</p>
      ) : (
        <TableContainer>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("projects:detail.invoices.col_number")}</TableHead>
                <TableHead>{t("projects:detail.invoices.col_status")}</TableHead>
                <TableHead className="text-right">{t("projects:detail.invoices.col_total")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.map((invoice) => {
                const meta = INVOICE_STATUS_META[deriveInvoiceDisplayStatus(invoice)];
                return (
                  <TableRow
                    key={invoice.id}
                    className="h-11 cursor-pointer hover:bg-slate-50"
                    onClick={() => navigate(`/invoices/${invoice.id}`)}
                  >
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-2">
                        <Link
                          to={`/invoices/${invoice.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="whitespace-nowrap hover:underline"
                        >
                          {invoice.invoiceNumber ?? t("projects:detail.invoices.draft")}
                        </Link>
                        {invoice.isDeposit && invoice.docType !== "CREDIT_NOTE" && (
                          <Badge className="shrink-0 bg-slate-100 text-slate-700">{t("projects:detail.invoices.deposit")}</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge className={meta.badge}>{meta.label}</Badge>
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {invoice.ttcTotal === null ? EM_DASH : formatEur(invoice.ttcTotal)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}
