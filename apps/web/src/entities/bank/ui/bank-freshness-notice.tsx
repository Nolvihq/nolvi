import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { InvoiceBankInfoDto } from "@nolvi/shared";
import { formatDateParis } from "@/entities/invoice/model";
import { bankFreshness } from "../freshness";

// Fraîcheur du relevé bancaire, lisible par le propriétaire avant une relance. Aucune des deux variantes ne
// bloque quoi que ce soit : elles informent seulement. Le texte n'est jamais repris dans l'email du client.

interface BankFreshnessNoticeProps {
  bank: InvoiceBankInfoDto;
  /** `meta` : lignes discrètes de la carte méta. `reminder` : encadré des dialogues de relance. */
  variant: "meta" | "reminder";
}

const LINK_CLASS = "underline underline-offset-2 hover:no-underline";

export function BankFreshnessNotice({ bank, variant }: BankFreshnessNoticeProps) {
  const { t } = useTranslation();
  const view = bankFreshness(bank);
  const line =
    view.line === "up_to" && view.date !== null
      ? t("banking:freshness.up_to", { date: formatDateParis(view.date) })
      : t("banking:freshness.none");
  const openBank = (
    <Link to="/banking" className={LINK_CLASS}>
      {t("banking:freshness.open_bank")}
    </Link>
  );

  if (variant === "meta") {
    return (
      <>
        <span className="text-xs text-slate-500">{line}</span>
        {view.pending && (
          <span className="text-xs text-amber-700">
            {t("banking:freshness.pending")} · {openBank}
          </span>
        )}
      </>
    );
  }

  const warning =
    view.warning === "before_due"
      ? t("banking:freshness.warning_before_due")
      : view.warning === "no_statement"
        ? t("banking:freshness.warning_none")
        : null;
  const needsAttention = view.pending || warning !== null;
  const tone = needsAttention ? "border-amber-300 bg-amber-50 text-amber-900" : "border-slate-200 bg-slate-50 text-slate-700";

  return (
    <div className={`flex flex-col gap-1 rounded-md border p-3 text-sm ${tone}`}>
      {view.pending && (
        <p className="font-medium">
          {t("banking:freshness.pending_reminder")} {openBank}
        </p>
      )}
      <p>{line}</p>
      {warning !== null && <p>{warning}</p>}
    </div>
  );
}
