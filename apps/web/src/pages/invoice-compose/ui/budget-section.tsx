import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { BudgetSnapshotLine, InvoiceListItemDto } from "@kessel/shared";
import { Checkbox } from "@/shared/ui/checkbox";
import { formatEur } from "@/shared/lib/format";

// Section « Lignes du budget » : tout ou rien (D-16). Aperçu en lecture seule du snapshot du projet,
// décochée par défaut pour éviter la double facturation du budget (B-10). Verrouillée quand le budget
// est déjà porté par une facture active (D-09) ; le serveur (409) reste l'autorité.

const LOCKED_HELP_ID = "compose-budget-locked-help";

interface BudgetSectionProps {
  lines: readonly BudgetSnapshotLine[];
  included: boolean;
  onIncludedChange: (included: boolean) => void;
  existingBudgetInvoice: InvoiceListItemDto | null;
  hasAvailableDeposits: boolean;
}

export function BudgetSection({
  lines,
  included,
  onIncludedChange,
  existingBudgetInvoice,
  hasAvailableDeposits,
}: BudgetSectionProps) {
  const { t } = useTranslation();
  const hasLines = lines.length > 0;
  const linesCount = t("invoice-compose:budget.lines", { count: lines.length });

  if (existingBudgetInvoice) {
    const isDraft = existingBudgetInvoice.status === "DRAFT";
    return (
      <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between opacity-60">
          <div className="flex items-center gap-2">
            <Checkbox
              aria-label={t("invoice-compose:budget.include_aria")}
              aria-describedby={LOCKED_HELP_ID}
              checked={false}
              disabled
              onCheckedChange={onIncludedChange}
            />
            <h2 className="text-base font-semibold text-slate-900">{t("invoice-compose:budget.title")}</h2>
          </div>
          <p className="text-xs text-slate-500">{linesCount}</p>
        </div>
        <div id={LOCKED_HELP_ID} className="mt-3 flex flex-col gap-1">
          <p className="text-xs text-slate-500">{t("invoice-compose:budget.already_billed")}</p>
          <Link
            to={`/invoices/${existingBudgetInvoice.id}`}
            className="inline-flex items-center gap-1 text-xs font-semibold underline"
          >
            {existingBudgetInvoice.status === "DRAFT" || existingBudgetInvoice.invoiceNumber === null
              ? t("invoice-compose:budget.view_draft")
              : t("invoice-compose:budget.view_invoice", { number: existingBudgetInvoice.invoiceNumber })}
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </Link>
          <p className="text-xs text-slate-500">{isDraft ? t("invoice-compose:budget.delete_draft_hint") : t("invoice-compose:budget.credit_note_hint")}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Checkbox
            aria-label={t("invoice-compose:budget.include_aria")}
            checked={included}
            disabled={!hasLines}
            onCheckedChange={onIncludedChange}
          />
          <h2 className="text-base font-semibold text-slate-900">{t("invoice-compose:budget.title")}</h2>
        </div>
        <p className="text-xs text-slate-500">{linesCount}</p>
      </div>

      <div className={included ? "mt-3" : "mt-3 opacity-60"}>
        <p className="text-xs text-slate-500">{t("invoice-compose:budget.all_added")}</p>
        {included && hasLines && hasAvailableDeposits && (
          <p className="mt-1 text-xs text-slate-500">{t("invoice-compose:budget.deposits_proposed")}</p>
        )}
        {!hasLines ? (
          <p className="mt-3 text-sm text-slate-500">{t("invoice-compose:budget.no_lines")}</p>
        ) : (
          included && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="py-2 font-semibold">{t("invoice-compose:budget.col_description")}</th>
                    <th className="py-2 text-right font-semibold">{t("invoice-compose:budget.col_qty")}</th>
                    <th className="py-2 text-right font-semibold">{t("invoice-compose:budget.col_unit_price")}</th>
                    <th className="py-2 text-right font-semibold">{t("invoice-compose:budget.col_total")}</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, index) => (
                    <tr key={`${line.label}-${index}`} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 text-slate-900">{line.label}</td>
                      <td className="py-2 text-right tabular-nums">{line.qty}</td>
                      <td className="py-2 text-right tabular-nums">{formatEur(line.unitPrice)}</td>
                      <td className="py-2 text-right tabular-nums">{formatEur(line.lineTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>
    </section>
  );
}
