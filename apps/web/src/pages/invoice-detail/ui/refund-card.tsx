import { useTranslation } from "react-i18next";
import type { RefundDto } from "@nolvi/shared";
import { Badge } from "@/shared/ui/badge";
import { Skeleton } from "@/shared/ui/skeleton";
import { formatDateTime } from "@/shared/lib/format";
import { formatEur } from "@/shared/lib/format-eur";
import { TRANSMISSION_HUE_CLASS } from "@/entities/einvoicing/transmission-model";
import { useCreditNoteRefund } from "@/entities/refund/api";
import { isPolling, refundBadge, refundFactsKey } from "@/entities/refund/model";

// Carte « Remboursement » de la fiche d'un avoir (02-UI-SPEC S2, RFD-02, RFD-05, D-20). Le web met en forme ce que
// l'API renvoie : il ne calcule ni statut, ni motif de blocage, ni montant. Aucun identifiant ni message Stripe
// n'est jamais affiché (D-12). L'avoir reste émis et valide : le badge de l'avoir n'est jamais touché ici.

const CENTS_PER_EUR = 100;

export interface RefundCardViewProps {
  refund: RefundDto;
  creditNoteNumber: string;
}

export function RefundCardView({ refund, creditNoteNumber }: RefundCardViewProps) {
  const { t } = useTranslation();
  const badge = refundBadge(refund);

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-slate-900">{t("refund:card.title")}</h2>
        <div aria-live="polite" aria-atomic="true">
          <Badge className={`${TRANSMISSION_HUE_CLASS[badge.tone]} whitespace-nowrap`}>{t(badge.labelKey)}</Badge>
        </div>
      </div>

      <p className="mt-1 text-xs text-slate-500">{t("refund:card.reassurance", { number: creditNoteNumber })}</p>

      <p className="mt-3 min-w-0 break-words text-sm text-slate-700">
        {t(refundFactsKey(refund.channel), {
          amount: formatEur(refund.amountCents / CENTS_PER_EUR),
          date: formatDateTime(refund.createdAt),
        })}
      </p>

      {isPolling(refund.status) && <p className="mt-3 text-xs text-slate-500">{t("refund:card.polling")}</p>}
    </section>
  );
}

export interface RefundCardProps {
  creditNoteId: string;
  creditNoteNumber: string;
  enabled: boolean;
}

// Conteneur : squelette au premier chargement, rien en cas d'erreur (la fiche de l'avoir reste utilisable) et rien
// sans remboursement (avoir antérieur à la phase ou sans net à rembourser, D-04).
export function RefundCard({ creditNoteId, creditNoteNumber, enabled }: RefundCardProps) {
  const { data, isLoading, isError } = useCreditNoteRefund(creditNoteId, enabled);

  if (!enabled || isError) return null;
  if (isLoading) return <Skeleton className="mb-6 h-24 w-full" />;
  const refund = data?.refund ?? null;
  if (refund === null) return null;

  return <RefundCardView refund={refund} creditNoteNumber={creditNoteNumber} />;
}
