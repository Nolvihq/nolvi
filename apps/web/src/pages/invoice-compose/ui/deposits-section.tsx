import type { AvailableDepositDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Skeleton } from "@/shared/ui/skeleton";
import { formatEur } from "@/shared/lib/format-eur";
import { isZeroAmount, resolveDepositChecked, depositRefKey } from "@/entities/invoice/compose";
import { formatDateParis, formatVatRate } from "@/entities/invoice/model";

// Section « Acomptes à déduire » (D-09) : sélection explicite des acomptes encaissés du projet à reprendre
// sur la facture. Fail-closed : tant que la liste n'est pas chargée, la page bloque la création. Le serveur
// plafonne et reste l'autorité, l'UI n'estime pas la déduction par taux (U-04).

export const DEPOSITS_HELP =
  "Un acompte n'est déduit que sur des lignes au même taux de TVA. La déduction est plafonnée au total de la facture : le reste demeure disponible pour la suivante.";
export const DEPOSITS_LOAD_ERROR_MESSAGE = "Impossible de charger les acomptes du projet.";
const PARTIALLY_DEDUCTED_LABEL = "Déjà déduit en partie.";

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

function pluralAcomptes(count: number): string {
  return `${count} ${count === 1 ? "acompte" : "acomptes"}`;
}

function depositLabel(deposit: AvailableDepositDto): string {
  const date = formatDateParis(deposit.collectedAt);
  return deposit.invoiceNumber === null
    ? `Acompte encaissé le ${date} (sans facture)`
    : `Acompte ${deposit.invoiceNumber} · ${date}`;
}

function depositCheckboxName(deposit: AvailableDepositDto): string {
  return `Déduire l'acompte ${deposit.invoiceNumber ?? formatDateParis(deposit.collectedAt)}`;
}

/** Un segment par taux restant ; un taux dont le reste est 0 n'apparaît pas. */
function rateDetail(deposit: AvailableDepositDto): string {
  const segments = deposit.byRate
    .filter((rate) => !isZeroAmount(rate.remainingHt))
    .map((rate) => `TVA ${formatVatRate(rate.vatRate)} : ${formatEur(rate.remainingHt)} HT disponible`);
  return [`Encaissé : ${formatEur(deposit.collectedAmountTtc)} TTC`, ...segments].join(" · ");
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
  if (isPending) return <Skeleton className="mb-6 h-24 w-full" />;

  if (isError) {
    return (
      <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
        <h2 className="mb-4 text-base font-semibold text-slate-900">Acomptes à déduire</h2>
        <p className="text-sm text-slate-700">{DEPOSITS_LOAD_ERROR_MESSAGE}</p>
        <Button variant="outline" onClick={onRetry} className="mt-4">
          Réessayer
        </Button>
      </section>
    );
  }

  if (deposits.length === 0) return null;

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-base font-semibold text-slate-900">Acomptes à déduire</h2>
        <p className="text-xs text-slate-500">{pluralAcomptes(deposits.length)}</p>
      </div>
      <p className="mt-4 text-xs text-slate-500">{DEPOSITS_HELP}</p>
      <ul role="list" className="mt-2">
        {deposits.map((deposit) => (
          <li key={depositRefKey(deposit.ref)}>
            <label className="flex min-h-11 cursor-pointer items-start gap-4 border-b border-slate-100 py-4 last:border-0">
              <span className="mt-1">
                <Checkbox
                  aria-label={depositCheckboxName(deposit)}
                  checked={resolveDepositChecked(deposit.ref, includeBudget, touched)}
                  disabled={disabled}
                  onCheckedChange={(checked) => onToggle(deposit.ref, checked)}
                />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <span className="min-w-0 break-words">
                  <span className="block text-sm text-slate-900">{depositLabel(deposit)}</span>
                  <span className="block text-xs text-slate-500">{rateDetail(deposit)}</span>
                  {deposit.partiallyDeducted && (
                    <span className="block text-xs text-slate-500">{PARTIALLY_DEDUCTED_LABEL}</span>
                  )}
                </span>
                <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">
                  Reste : {formatEur(deposit.remainingHt)} HT
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
