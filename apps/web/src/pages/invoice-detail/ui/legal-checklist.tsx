import { useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink } from "lucide-react";
import type { ClientOrgDto } from "@kessel/shared";
import { cn } from "@/shared/lib/utils";
import { ClientOrgEditDialog } from "@/features/client-org-edit/ui/client-org-edit-dialog";
import type { MissingLegalField } from "@/entities/invoice/model";
import { legalItemLabel } from "@/entities/invoice/status";

// Carte de pré-émission (D-08, B-05) : chaque champ légal manquant + le chemin direct de correction.
// Vendeur -> /settings/legal (owner) ; acheteur -> dialog « Modifier l'organisation » en mode strict ;
// pas de client -> rattachement. Le serveur reste l'autorité (garde d'identité légale à l'émission).

export const LEGAL_CHECKLIST_ID = "legal-checklist-title";

const LINK_BUTTON_CLASS = "text-xs text-slate-900 underline underline-offset-2 hover:no-underline";
const OWNER_HINT = "À compléter par le propriétaire de l'organisation.";
const NO_CLIENT_HINT = "Aucun client rattaché. Rattachez un client avant d'émettre.";

interface LegalMissingListProps {
  missing: readonly MissingLegalField[];
  isOwner: boolean;
  client: ClientOrgDto | null;
  /** Absent hors brouillon (ex. dialogue d'avoir) : seul le libellé est affiché. */
  onAttachClient?: () => void;
  onFocusCategory?: () => void;
}

interface LegalChecklistProps extends Omit<LegalMissingListProps, "onAttachClient"> {
  onAttachClient: () => void;
}

function summaryText(count: number): string {
  return count === 0 ? "Aucune information à compléter" : `${count} information(s) à compléter`;
}

function SellerAction({ isOwner }: { isOwner: boolean }) {
  if (!isOwner) return <span className="text-xs text-slate-500">{OWNER_HINT}</span>;
  return (
    <Link to="/settings/legal" className={cn(LINK_BUTTON_CLASS, "inline-flex items-center gap-1")}>
      Compléter dans Identité légale
      <ExternalLink className="h-3 w-3" aria-hidden="true" />
    </Link>
  );
}

const CLIENT_LEGAL_FIELDS: readonly string[] = ["siren", "siret"];

// SIREN/SIRET du client : owner-only côté serveur (403 sinon).
function BuyerAction({ isOwner, onEdit, item }: { isOwner: boolean; onEdit: () => void; item: MissingLegalField }) {
  if (!isOwner && CLIENT_LEGAL_FIELDS.includes(item.field)) {
    return <span className="text-xs text-slate-500">{OWNER_HINT}</span>;
  }
  return (
    <button type="button" className={cn(LINK_BUTTON_CLASS, "self-start")} onClick={onEdit}>
      Modifier le client
    </button>
  );
}

export function LegalMissingList({ missing, isOwner, client, onAttachClient, onFocusCategory }: LegalMissingListProps) {
  const [editOpen, setEditOpen] = useState(false);

  return (
    <>
      <ul role="list" className="mt-3 flex flex-col gap-2">
        {missing.map((item) => (
          <li key={`${item.scope}-${item.field}`} className="flex flex-col gap-0.5 text-sm text-slate-900">
            {item.scope === "buyer" && item.field === "client" ? (
              <>
                <span>{NO_CLIENT_HINT}</span>
                {onAttachClient && (
                  <button type="button" className={cn(LINK_BUTTON_CLASS, "self-start")} onClick={onAttachClient}>
                    Choisir un client
                  </button>
                )}
              </>
            ) : (
              <>
                <span>{legalItemLabel(item)}</span>
                {item.scope === "seller" && <SellerAction isOwner={isOwner} />}
                {item.scope === "invoice" && onFocusCategory && (
                  <button type="button" className={cn(LINK_BUTTON_CLASS, "self-start")} onClick={onFocusCategory}>
                    Choisir la catégorie
                  </button>
                )}
                {item.scope === "buyer" && (
                  <BuyerAction isOwner={isOwner} item={item} onEdit={() => setEditOpen(true)} />
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {client && <ClientOrgEditDialog open={editOpen} onOpenChange={setEditOpen} clientOrg={client} strict />}
    </>
  );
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
