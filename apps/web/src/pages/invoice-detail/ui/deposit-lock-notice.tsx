import { useTranslation } from "react-i18next";
import { Lock } from "lucide-react";
import { formatDateParis } from "@/entities/invoice/model";

// D-05, D-06 : un brouillon d'acompte vient du paiement encaissé, seuls le client et l'identité légale se complètent.
// G-03-10 : sur un brouillon au taux par défaut (budget illisible), le taux de TVA se complète aussi.

interface DepositLockNoticeProps {
  /** ISO de l'encaissement (Payment.paidAt) ; absent : la date est omise. */
  collectedAt: string | null;
  /** Brouillon de repli : le taux de TVA est corrigeable (canCorrectDepositRate). */
  rateEditable?: boolean;
}

export function DepositLockNotice({ collectedAt, rateEditable = false }: DepositLockNoticeProps) {
  const { t } = useTranslation();
  const collected = collectedAt
    ? t("invoice-detail:deposit.collected_on", { date: formatDateParis(collectedAt) })
    : t("invoice-detail:deposit.collected");
  return (
    <div className="mb-6 flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
      <Lock className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="flex-1">
        {rateEditable
          ? t("invoice-detail:deposit.lock_rate_editable", { collected })
          : t("invoice-detail:deposit.lock", { collected })}
      </p>
    </div>
  );
}
