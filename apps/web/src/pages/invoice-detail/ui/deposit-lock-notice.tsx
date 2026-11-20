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
  const collected = collectedAt ? `paiement encaissé le ${formatDateParis(collectedAt)}` : "paiement encaissé";
  return (
    <div className="mb-6 flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
      <Lock className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="flex-1">
        {rateEditable
          ? `Brouillon verrouillé : le montant vient du ${collected}. Seuls le client rattaché, l'identité légale et le taux de TVA (budget du projet illisible) se complètent.`
          : `Brouillon verrouillé : le montant et les lignes viennent du ${collected}. Seuls le client rattaché et l'identité légale se complètent.`}
      </p>
    </div>
  );
}
