import { Lock } from "lucide-react";
import { formatDateParis } from "@/entities/invoice/model";

// D-05, D-06 : un brouillon d'acompte vient du paiement encaissé, seuls le client et l'identité légale se complètent.

interface DepositLockNoticeProps {
  /** ISO de l'encaissement (Payment.paidAt) ; absent : la date est omise. */
  collectedAt: string | null;
}

export function DepositLockNotice({ collectedAt }: DepositLockNoticeProps) {
  const collected = collectedAt ? `paiement encaissé le ${formatDateParis(collectedAt)}` : "paiement encaissé";
  return (
    <div className="mb-6 flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
      <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="flex-1">
        Brouillon verrouillé : le montant et les lignes viennent du {collected}. Seuls le client rattaché et
        l'identité légale se complètent.
      </p>
    </div>
  );
}
