import { useEffect, useRef } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { formatEur } from "@/shared/lib/format";
import {
  VAT_RATE_OPTIONS,
  estimateLineHt,
  type FreeLineDraft,
  type FreeLineErrors,
} from "@/entities/invoice/compose";

// Éditeur contrôlé des lignes libres d'une facture (création et édition de brouillon). Mises à jour
// immuables ; seule une estimation « HT estimé » est affichée, jamais de TVA ni de total (B-11).

interface FreeLinesEditorProps {
  lines: readonly FreeLineDraft[];
  onChange: (next: FreeLineDraft[]) => void;
  errors: Readonly<Record<string, FreeLineErrors>>;
  defaultVat: number;
  vatLocked: boolean;
  disabled?: boolean;
}

const ERROR_CLASS = "border-red-400";

function fieldClass(error: string | undefined): string | undefined {
  return error ? ERROR_CLASS : undefined;
}

export function FreeLinesEditor({ lines, onChange, errors, defaultVat, vatLocked, disabled = false }: FreeLinesEditorProps) {
  const { t } = useTranslation();
  const descriptionRefs = useRef(new Map<string, HTMLInputElement>());
  const focusKey = useRef<string | null>(null);

  useEffect(() => {
    if (focusKey.current === null) return;
    descriptionRefs.current.get(focusKey.current)?.focus();
    focusKey.current = null;
  }, [lines]);

  // Après une validation en échec, le focus va sur la première ligne en erreur.
  useEffect(() => {
    const firstInvalid = lines.find((l) => errors[l.key] !== undefined);
    if (!firstInvalid) return;
    descriptionRefs.current.get(firstInvalid.key)?.focus();
    // Dépend de `errors` seul : ne doit pas voler le focus à chaque frappe.
  }, [errors]);

  const update = (key: string, patch: Partial<FreeLineDraft>) => {
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const remove = (key: string) => onChange(lines.filter((l) => l.key !== key));

  const add = () => {
    const key = crypto.randomUUID();
    focusKey.current = key;
    onChange([...lines, { key, description: "", quantity: "1", unitPrice: "", vatRate: defaultVat, vatTouched: false }]);
  };

  return (
    <div className="flex flex-col gap-4">
      {lines.map((line) => {
        const lineErrors = errors[line.key] ?? {};
        const estimate = estimateLineHt(line.quantity, line.unitPrice);
        return (
          <div key={line.key} className="border-b border-slate-100 pb-4 last:border-0">
            {/* 768 px est la plus petite largeur servie : la colonne de contenu n'y mesure que 430 px. Entre md et xl, la
                description prend sa propre ligne (4 colonnes dessous) ; la rangée unique demande la largeur xl. */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,6rem)_minmax(0,9rem)_minmax(0,7rem)_auto] md:items-start xl:grid-cols-[minmax(0,1fr)_6rem_9rem_7rem_auto]">
              <div className="flex min-w-0 flex-col md:col-span-4 xl:col-span-1">
                <Label htmlFor={`free-desc-${line.key}`} className="mb-1.5">
                  {t("invoice-issue:free_lines.description")}
                </Label>
                <Input
                  id={`free-desc-${line.key}`}
                  ref={(el) => {
                    if (el) descriptionRefs.current.set(line.key, el);
                    else descriptionRefs.current.delete(line.key);
                  }}
                  value={line.description}
                  disabled={disabled}
                  aria-invalid={Boolean(lineErrors.description)}
                  className={fieldClass(lineErrors.description)}
                  onChange={(e) => update(line.key, { description: e.target.value })}
                />
                {lineErrors.description && <p className="mt-1 text-xs text-red-600">{lineErrors.description}</p>}
              </div>

              <div className="flex flex-col">
                <Label htmlFor={`free-qty-${line.key}`} className="mb-1.5">
                  {t("invoice-issue:free_lines.quantity")}
                </Label>
                <Input
                  id={`free-qty-${line.key}`}
                  inputMode="decimal"
                  value={line.quantity}
                  disabled={disabled}
                  aria-invalid={Boolean(lineErrors.quantity)}
                  className={fieldClass(lineErrors.quantity)}
                  onChange={(e) => update(line.key, { quantity: e.target.value })}
                />
                {lineErrors.quantity && <p className="mt-1 text-xs text-red-600">{lineErrors.quantity}</p>}
              </div>

              <div className="flex flex-col">
                <Label htmlFor={`free-price-${line.key}`} className="mb-1.5">
                  {t("invoice-issue:free_lines.unit_price")}
                </Label>
                <Input
                  id={`free-price-${line.key}`}
                  inputMode="decimal"
                  value={line.unitPrice}
                  disabled={disabled}
                  aria-invalid={Boolean(lineErrors.unitPrice)}
                  className={fieldClass(lineErrors.unitPrice)}
                  onChange={(e) => update(line.key, { unitPrice: e.target.value })}
                />
                {lineErrors.unitPrice && <p className="mt-1 text-xs text-red-600">{lineErrors.unitPrice}</p>}
              </div>

              <div className="flex flex-col">
                <Label htmlFor={`free-vat-${line.key}`} className="mb-1.5">
                  {t("invoice-issue:free_lines.vat")}
                </Label>
                <Select
                  value={String(line.vatRate)}
                  disabled={disabled || vatLocked}
                  onValueChange={(value) => update(line.key, { vatRate: Number(value), vatTouched: true })}
                >
                  <SelectTrigger id={`free-vat-${line.key}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {VAT_RATE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={String(option.value)}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="px-2 md:mt-7 md:justify-self-start"
                aria-label={t("invoice-issue:free_lines.remove")}
                disabled={disabled}
                onClick={() => remove(line.key)}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
            {estimate !== null && (
              <p className="mt-1 text-xs tabular-nums text-slate-500">
                {t("invoice-issue:free_lines.estimate", { amount: formatEur(estimate) })}
              </p>
            )}
          </div>
        );
      })}

      <div>
        <Button type="button" variant="ghost" disabled={disabled} onClick={add}>
          <Plus className="h-4 w-4" />
          {t("invoice-issue:free_lines.add")}
        </Button>
      </div>
    </div>
  );
}
