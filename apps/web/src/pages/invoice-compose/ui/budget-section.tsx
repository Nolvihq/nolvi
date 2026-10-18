import type { BudgetSnapshotLine } from "@kessel/shared";
import { Checkbox } from "@/shared/ui/checkbox";
import { formatEur } from "@/shared/lib/format-eur";

// Section « Lignes du budget » : tout ou rien (D-16). Aperçu en lecture seule du snapshot du projet,
// décochée par défaut pour éviter la double facturation du budget (B-10).

interface BudgetSectionProps {
  lines: readonly BudgetSnapshotLine[];
  included: boolean;
  onIncludedChange: (included: boolean) => void;
}

function pluralLignes(count: number): string {
  return `${count} ${count === 1 ? "ligne" : "lignes"}`;
}

export function BudgetSection({ lines, included, onIncludedChange }: BudgetSectionProps) {
  const hasLines = lines.length > 0;
  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Checkbox
            aria-label="Inclure les lignes du budget"
            checked={included}
            disabled={!hasLines}
            onCheckedChange={onIncludedChange}
          />
          <h2 className="text-base font-semibold text-slate-900">Lignes du budget</h2>
        </div>
        <p className="text-xs text-slate-500">{pluralLignes(lines.length)}</p>
      </div>

      <div className={included ? "mt-3" : "mt-3 opacity-60"}>
        <p className="text-xs text-slate-500">Toutes les lignes du budget du projet sont ajoutées à la facture.</p>
        {!hasLines ? (
          <p className="mt-3 text-sm text-slate-500">Ce projet n'a pas de lignes de budget.</p>
        ) : (
          included && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="py-2 font-semibold">Description</th>
                    <th className="py-2 text-right font-semibold">Qté</th>
                    <th className="py-2 text-right font-semibold">PU HT</th>
                    <th className="py-2 text-right font-semibold">Total HT</th>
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
