import { useTranslation } from "react-i18next";
import type { InvoiceTransmissionBadgeDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { TableCell, TableHead } from "@/shared/ui/table";
import { EM_DASH } from "@/shared/lib/format-eur";
import { TRANSMISSION_HUE_CLASS, transmissionBadge } from "@/entities/einvoicing/transmission-model";

// Colonne « Transmission » de la liste des factures (06-UI-SPEC S3, EINV-03). Rendue seulement si au moins une
// facture de la liste a une transmission (A-12) ; le chargement est couvert par les lignes Skeleton existantes.
// Pastille en whitespace-nowrap : le libellé le plus long tient dans le tableau overflow-x-auto de la page.

export function TransmissionHead() {
  const { t } = useTranslation();
  return <TableHead scope="col">{t("einvoicing:list.column")}</TableHead>;
}

export function TransmissionCell({ transmission }: { transmission: InvoiceTransmissionBadgeDto | null | undefined }) {
  const { t } = useTranslation();
  if (!transmission) {
    return (
      <TableCell>
        <span className="text-slate-400">{EM_DASH}</span>
      </TableCell>
    );
  }
  const badge = transmissionBadge(transmission);
  return (
    <TableCell>
      <Badge className={`${TRANSMISSION_HUE_CLASS[badge.hue]} whitespace-nowrap`}>{t(badge.labelKey)}</Badge>
    </TableCell>
  );
}
