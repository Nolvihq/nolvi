import type { AvailableDepositDto } from "@kessel/shared";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Skeleton } from "@/shared/ui/skeleton";
import { formatEur } from "@/shared/lib/format";
import { isZeroAmount, resolveDepositChecked, depositRefKey } from "@/entities/invoice/compose";
import { formatDateParis, formatVatRate } from "@/entities/invoice/model";

// Section « Acomptes à déduire » (D-09) : sélection explicite des acomptes encaissés du projet à reprendre
// sur la facture. Fail-closed : tant que la liste n'est pas chargée, la page bloque la création. Le serveur
// plafonne et reste l'autorité, l'UI n'estime pas la déduction par taux (U-04).

interface DepositsSectionProps {
  deposits: readonly AvailableDepositDto[];
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
  includeBudget: boolean;
  touched: ReadonlyMap<string, boolean>;
  onToggle: (ref: AvailableDepositDto["ref"], checked: boolean) => void;
  disabled: boolean;
}

function depositLabel(t: TFunction, deposit: AvailableDepositDto): string {
  const date = formatDateParis(deposit.collectedAt);
  return deposit.invoiceNumber === null
    ? t("invoice-compose:deposits.label_no_invoice", { date })
    : t("invoice-compose:deposits.label", { number: deposit.invoiceNumber, date });
}

function depositCheckboxName(t: TFunction, deposit: AvailableDepositDto): string {
  return t("invoice-compose:deposits.checkbox", {
    reference: deposit.invoiceNumber ?? formatDateParis(deposit.collectedAt),
  });
}

/** Un segment par taux restant ; un taux dont le reste est 0 n'apparaît pas. */
function rateDetail(t: TFunction, deposit: AvailableDepositDto): string {
  const segments = deposit.byRate
    .filter((rate) => !isZeroAmount(rate.remainingHt))
    .map((rate) =>
      t("invoice-compose:deposits.rate_available", {
        rate: formatVatRate(rate.vatRate),
        amount: formatEur(rate.remainingHt),
      }),
    );
  const collected = t("invoice-compose:deposits.collected", { amount: formatEur(deposit.collectedAmountTtc) });
  return [collected, ...segments].join(" · ");
}

export function DepositsSection({
  deposits,
  isPending,
  isError,
  onRetry,
  includeBudget,
  touched,
  onToggle,
  disabled,
}: DepositsSectionProps) {
  const { t } = useTranslation();
  if (isPending) return <Skeleton className="mb-6 h-24 w-full" />;

  if (isError) {
    return (
      <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
        <h2 className="mb-4 text-base font-semibold text-slate-900">{t("invoice-compose:deposits.title")}</h2>
        <p className="text-sm text-red-600">{t("invoice-compose:deposits.load_error")}</p>
        <Button variant="outline" onClick={onRetry} className="mt-4">
          {t("common:actions.retry")}
        </Button>
      </section>
    );
  }

  if (deposits.length === 0) return null;

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-base font-semibold text-slate-900">{t("invoice-compose:deposits.title")}</h2>
        <p className="text-xs text-slate-500">{t("invoice-compose:deposits.count", { count: deposits.length })}</p>
      </div>
      <p className="mt-4 text-xs text-slate-500">{t("invoice-compose:deposits.help")}</p>
      <ul role="list" className="mt-2">
        {deposits.map((deposit) => (
          <li key={depositRefKey(deposit.ref)}>
            <label className="flex min-h-11 cursor-pointer items-start gap-4 border-b border-slate-100 py-4 last:border-0">
              <span className="mt-1">
                <Checkbox
                  aria-label={depositCheckboxName(t, deposit)}
                  checked={resolveDepositChecked(deposit.ref, includeBudget, touched)}
                  disabled={disabled}
                  onCheckedChange={(checked) => onToggle(deposit.ref, checked)}
                />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <span className="min-w-0 break-words">
                  <span className="block text-sm text-slate-900">{depositLabel(t, deposit)}</span>
                  <span className="block text-xs text-slate-500">{rateDetail(t, deposit)}</span>
                  {deposit.partiallyDeducted && (
                    <span className="block text-xs text-slate-500">{t("invoice-compose:deposits.partially_deducted")}</span>
                  )}
                </span>
                <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">
                  {t("invoice-compose:deposits.remaining", { amount: formatEur(deposit.remainingHt) })}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
