import { useTranslation } from "react-i18next";
import type { InvoiceDetailDto, InvoiceTransmissionDetailDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { formatDateTime } from "@/shared/lib/format";
import { useInvoiceTransmission } from "@/entities/einvoicing/transmission-api";
import { TRANSMISSION_HUE_CLASS, isTerminal, transmissionBadge } from "@/entities/einvoicing/transmission-model";

// Carte « Transmission à la plateforme » de la fiche facture (06-UI-SPEC S4, EINV-03, D-12).
// Hors brouillon, seulement si le DTO porte une transmission. Le web met en forme ce que l'API renvoie :
// il ne recalcule ni statut, ni périmètre, ni droit de renvoi.

// L'empreinte est rendue en police mono au milieu de la phrase traduite : on coupe le texte à la place du jeton.
const HASH_TOKEN = "[[HASH]]";

function FrozenLine({ hash }: { hash: string }) {
  const { t } = useTranslation();
  const [before = "", after = ""] = t("einvoicing:card.frozen", {
    hash: HASH_TOKEN,
    interpolation: { escapeValue: false },
  }).split(HASH_TOKEN);
  return (
    <p className="mt-1 text-xs text-slate-500">
      {before}
      <span className="break-all font-mono text-xs">{hash}</span>
      {after}
    </p>
  );
}

export interface TransmissionCardViewProps {
  transmission: InvoiceTransmissionDetailDto;
}

export function TransmissionCardView({ transmission }: TransmissionCardViewProps) {
  const { t } = useTranslation();
  const badge = transmissionBadge(transmission);
  const waiting = !isTerminal(transmission.status) && transmission.status !== "DEPOSITED";

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-slate-900">{t("einvoicing:card.title")}</h2>
        <div aria-live="polite" aria-atomic="true">
          <Badge className={`${TRANSMISSION_HUE_CLASS[badge.hue]} whitespace-nowrap`}>{t(badge.labelKey)}</Badge>
        </div>
      </div>

      {transmission.frozenSha256 !== null && <FrozenLine hash={transmission.frozenSha256} />}

      {waiting && <p className="mt-3 text-xs text-slate-500">{t("einvoicing:card.updating")}</p>}

      {transmission.status === "DEPOSITED" && transmission.lastEventAt !== null && (
        <p className="mt-3 text-xs text-slate-500">
          {t("einvoicing:card.last_event", { date: formatDateTime(transmission.lastEventAt) })}
        </p>
      )}
    </section>
  );
}

export interface TransmissionCardProps {
  invoice: Pick<InvoiceDetailDto, "id" | "status">;
}

export function TransmissionCard({ invoice }: TransmissionCardProps) {
  const isDraft = invoice.status === "DRAFT";
  const { data } = useInvoiceTransmission(invoice.id, !isDraft);
  const transmission = data?.transmission ?? null;

  if (isDraft || transmission === null) return null;
  return <TransmissionCardView transmission={transmission} />;
}
