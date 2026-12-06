import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { InvoiceDetailDto } from "@nolvi/shared";
import { Badge } from "@/shared/ui/badge";
import { TRANSMISSION_HUE_CLASS } from "@/entities/einvoicing/transmission-model";
import { refundBadge } from "@/entities/refund/model";

// Renvoi depuis la facture d'origine vers le remboursement de son avoir (02-UI-SPEC S4, D-20). Donnée lue sur le DTO
// de la facture : aucune requête, aucun sondage, aucune action ici (l'action se fait sur la fiche de l'avoir).

const LINK_CLASS = "text-slate-900 underline underline-offset-2";

interface RefundPointerProps {
  invoice: Pick<InvoiceDetailDto, "docType" | "creditNoteRefund" | "creditNoteId" | "creditNoteNumber">;
}

// Rien pour un avoir (sa carte porte le remboursement), ni sans avoir, ni sans ligne de remboursement.
export function RefundPointer({ invoice }: RefundPointerProps) {
  const { t } = useTranslation();
  const { creditNoteRefund, creditNoteId, creditNoteNumber } = invoice;
  if (invoice.docType === "CREDIT_NOTE" || creditNoteRefund === null || creditNoteId === null) return null;
  const badge = refundBadge(creditNoteRefund);
  return (
    <div className="mb-6 flex flex-wrap items-center gap-2 text-sm text-slate-600">
      <span>{t("refund:pointer.label")}</span>
      <Badge className={`${TRANSMISSION_HUE_CLASS[badge.tone]} whitespace-nowrap`}>{t(badge.labelKey)}</Badge>
      <Link to={`/invoices/${creditNoteId}`} className={LINK_CLASS}>
        {t("refund:pointer.link", { number: creditNoteNumber ?? "" })}
      </Link>
    </div>
  );
}
