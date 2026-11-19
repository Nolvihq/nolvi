import { cn } from "@/shared/lib/utils";
import { LegalMissingList, type LegalMissingListProps } from "@/widgets/legal-missing-list/ui/legal-missing-list";

// Carte de pré-émission (D-08, B-05) : encadré « Avant d'émettre » autour de la liste des manques légaux.
// La liste elle-même vit dans le widget legal-missing-list (réutilisée par le dialogue d'avoir et l'éditeur de proposition).

export const LEGAL_CHECKLIST_ID = "legal-checklist-title";

interface LegalChecklistProps extends Omit<LegalMissingListProps, "onAttachClient"> {
  onAttachClient: () => void;
}

function summaryText(count: number): string {
  return count === 0 ? "Aucune information à compléter" : `${count} information(s) à compléter`;
}

export function LegalChecklist({ missing, isOwner, client, onAttachClient, onFocusCategory }: LegalChecklistProps) {
  const complete = missing.length === 0;

  return (
    <section
      aria-labelledby={LEGAL_CHECKLIST_ID}
      className={cn(
        "mb-6 rounded-lg border p-4",
        complete ? "border-green-200 bg-green-50 text-green-700" : "border-amber-300 bg-amber-50 text-amber-700",
      )}
    >
      <h2 id={LEGAL_CHECKLIST_ID} className="text-sm font-semibold">
        Avant d'émettre
      </h2>
      <p role="status" aria-live="polite" className="sr-only">
        {summaryText(missing.length)}
      </p>

      {complete ? (
        <p className="mt-1 text-sm">Identité légale complète. La facture peut être émise.</p>
      ) : (
        <>
          <p className="mt-1 text-sm">Complétez ces informations pour pouvoir émettre la facture :</p>
          <LegalMissingList
            missing={missing}
            isOwner={isOwner}
            client={client}
            onAttachClient={onAttachClient}
            onFocusCategory={onFocusCategory}
          />
        </>
      )}
    </section>
  );
}
