import { useTranslation } from "react-i18next";
import { i18n } from "@/shared/i18n";
import { cn } from "@/shared/lib/utils";
import { groupChecklist, LEGAL_CHECKLIST_ID } from "@/entities/invoice/model";
import { LegalMissingList, type LegalMissingListProps } from "@/widgets/legal-missing-list/ui/legal-missing-list";

// Carte de pré-émission (D-08, B-05) : encadré « Avant d'émettre » autour de la liste des manques légaux.
// La liste elle-même vit dans le widget legal-missing-list (réutilisée par le dialogue d'avoir et l'éditeur de proposition).

// L'id vit dans l'entité (une seule source) : le dialogue d'émission y renvoie le focus après un refus serveur.
export { LEGAL_CHECKLIST_ID };

interface LegalChecklistProps extends Omit<LegalMissingListProps, "onAttachClient"> {
  onAttachClient: () => void;
}

function summaryText(count: number): string {
  return i18n.t("invoice-detail:legal_checklist.summary", { count });
}

export function LegalChecklist({ missing, isOwner, client, onAttachClient, onFocusTarget }: LegalChecklistProps) {
  const { t } = useTranslation();
  const complete = missing.length === 0;
  const groups = groupChecklist(missing);
  const hasGroups = groups.transmission.length > 0;
  const listProps = { isOwner, client, onAttachClient, onFocusTarget };

  return (
    <section
      aria-labelledby={LEGAL_CHECKLIST_ID}
      className={cn(
        "mb-6 rounded-lg border p-4",
        complete ? "border-green-200 bg-green-50 text-green-700" : "border-amber-300 bg-amber-50 text-amber-700",
      )}
    >
      <h2 id={LEGAL_CHECKLIST_ID} tabIndex={-1} className="text-sm font-semibold">
        {t("invoice-detail:legal_checklist.title")}
      </h2>
      <p role="status" aria-live="polite" className="sr-only">
        {summaryText(missing.length)}
      </p>

      {complete ? (
        <p className="mt-1 text-sm">{t("invoice-detail:legal_checklist.complete")}</p>
      ) : (
        <>
          <p className="mt-1 text-sm">{t("invoice-detail:legal_checklist.incomplete")}</p>
          {hasGroups ? (
            <>
              {groups.legal.length > 0 && (
                <>
                  <h3 className="mt-3 text-xs font-semibold">{t("invoice-detail:legal_checklist.group_legal")}</h3>
                  <LegalMissingList missing={groups.legal} {...listProps} />
                </>
              )}
              <h3 className="mt-3 text-xs font-semibold">{t("invoice-detail:legal_checklist.group_transmission")}</h3>
              <LegalMissingList missing={groups.transmission} {...listProps} />
            </>
          ) : (
            <LegalMissingList missing={missing} {...listProps} />
          )}
        </>
      )}
    </section>
  );
}
