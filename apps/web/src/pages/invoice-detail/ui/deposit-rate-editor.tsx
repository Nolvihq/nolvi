import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { toast } from "@/shared/ui/sonner";
import { useUpdateInvoice } from "@/entities/invoice/api";
import { VAT_RATE_OPTIONS } from "@/entities/invoice/compose";

// G-03-10 : le budget du projet était illisible, l'acompte est au taux par défaut de l'organisation. L'owner ou un
// membre choisit le taux, puis corrige : le serveur recalcule la ligne depuis le montant encaissé (D-23). L'émission
// reste un clic séparé (D-05).

const SELECT_ID = "deposit-rate-select";

export interface DepositRateEditorProps {
  invoiceId: string;
  lines: readonly Pick<InvoiceDetailDto["lines"][number], "id" | "sourceType" | "vatRate">[];
}

export function DepositRateEditor({ invoiceId, lines }: DepositRateEditorProps) {
  const { t } = useTranslation();
  const depositLine = lines.find((line) => line.sourceType === "DEPOSIT");
  const currentRate = depositLine ? Number(depositLine.vatRate) : null;
  const [rate, setRate] = useState<number | null>(currentRate);
  const update = useUpdateInvoice(invoiceId);

  // Le détail se rafraîchit avec la ligne recalculée : le choix repart du taux désormais actuel.
  useEffect(() => {
    setRate(currentRate);
  }, [currentRate]);

  if (!depositLine || currentRate === null || rate === null) return null;

  const onCorrect = () =>
    update.mutate(
      { lineVatRates: [{ lineId: depositLine.id, vatRate: rate }] },
      {
        onSuccess: () => toast.success(t("invoice-detail:deposit.rate_success")),
        onError: () => toast.error(t("invoice-detail:deposit.rate_error")),
      },
    );

  return (
    <div className="mb-6 rounded-md border border-slate-200 bg-white p-4">
      <Label htmlFor={SELECT_ID}>{t("invoice-detail:deposit.rate_label")}</Label>
      <p className="mt-1 text-xs text-slate-500">{t("invoice-detail:deposit.rate_help")}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Select value={String(rate)} disabled={update.isPending} onValueChange={(value) => setRate(Number(value))}>
          <SelectTrigger id={SELECT_ID} className="h-9 w-28">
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
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={update.isPending || rate === currentRate}
          onClick={onCorrect}
        >
          {update.isPending ? t("invoice-detail:deposit.rate_pending") : t("invoice-detail:deposit.rate_submit")}
        </Button>
      </div>
    </div>
  );
}
