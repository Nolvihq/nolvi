import { useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ClientOrgDto } from "@kessel/shared";
import { cn } from "@/shared/lib/utils";
import { ClientOrgEditDialog } from "@/features/client-org-edit/ui/client-org-edit-dialog";
import { focusTargetFor, type FocusTarget, type MissingLegalField } from "@/entities/invoice/model";
import { legalItemLabel } from "@/entities/invoice/status";

// Liste des champs légaux manquants + le chemin direct de correction (D-08, B-05).
// Vendeur -> /settings/legal (owner) ; acheteur -> dialog « Modifier l'organisation » en mode strict ;
// pas de client -> rattachement. Le serveur reste l'autorité (garde d'identité légale à l'émission).
// Widget partagé : page facture (checklist, dialogue d'avoir) et éditeur de proposition (D-03).

const LINK_BUTTON_CLASS = "text-xs text-slate-900 underline underline-offset-2 hover:no-underline";

export interface LegalMissingListProps {
  missing: readonly MissingLegalField[];
  isOwner: boolean;
  client: ClientOrgDto | null;
  /** Absent hors brouillon (ex. dialogue d'avoir) : seul le libellé est affiché. */
  onAttachClient?: () => void;
  /** Absent hors brouillon : un item de portée facture n'a alors que son libellé. */
  onFocusTarget?: (target: FocusTarget) => void;
}

// Le numéro de TVA se corrige dans le réglage TVA, les autres champs vendeur dans l'identité légale.
function SellerAction({ isOwner, item }: { isOwner: boolean; item: MissingLegalField }) {
  const { t } = useTranslation();
  if (!isOwner) return <span className="text-xs text-slate-500">{t("legal:missing.owner_hint")}</span>;
  const isVat = item.field === "vatNumber";
  return (
    <Link to={isVat ? "/settings/vat" : "/settings/legal"} className={cn(LINK_BUTTON_CLASS, "inline-flex items-center gap-1")}>
      {isVat ? t("legal:missing.fix_vat") : t("legal:missing.complete_in_legal")}
      <ExternalLink className="h-3 w-3" aria-hidden="true" />
    </Link>
  );
}

// Libellé du bouton de correction par cible (clés littérales pour les garde-fous i18n).
function focusTargetLabel(target: FocusTarget, t: (key: string) => string): string {
  switch (target) {
    case "category":
      return t("legal:missing.choose_category");
    case "dueDate":
      return t("legal:missing.fix_due_date");
    case "lines":
      return t("legal:missing.fix_lines");
  }
}

// Un seul bouton par item de portée facture, seulement quand l'appelant sait focaliser (brouillon modifiable).
function FocusAction({ item, onFocusTarget }: { item: MissingLegalField; onFocusTarget: (target: FocusTarget) => void }) {
  const { t } = useTranslation();
  const target = focusTargetFor(item);
  if (!target) return null;
  return (
    <button type="button" className={cn(LINK_BUTTON_CLASS, "self-start")} onClick={() => onFocusTarget(target)}>
      {focusTargetLabel(target, t)}
    </button>
  );
}

const CLIENT_LEGAL_FIELDS: readonly string[] = ["siren", "siret", "routingAddress"];

// SIREN/SIRET et adresse de routage du client : owner-only côté serveur (403 sinon).
function BuyerAction({ isOwner, onEdit, item }: { isOwner: boolean; onEdit: () => void; item: MissingLegalField }) {
  const { t } = useTranslation();
  if (!isOwner && CLIENT_LEGAL_FIELDS.includes(item.field)) {
    return <span className="text-xs text-slate-500">{t("legal:missing.owner_hint")}</span>;
  }
  return (
    <button type="button" className={cn(LINK_BUTTON_CLASS, "self-start")} onClick={onEdit}>
      {t("legal:missing.edit_client")}
    </button>
  );
}

export function LegalMissingList({ missing, isOwner, client, onAttachClient, onFocusTarget }: LegalMissingListProps) {
  const { t } = useTranslation();
  const [editOpen, setEditOpen] = useState(false);

  return (
    <>
      <ul role="list" className="mt-3 flex flex-col gap-2">
        {missing.map((item) => (
          <li
            key={`${item.scope}-${item.field}-${item.kind ?? "missing"}`}
            className="flex flex-col gap-0.5 text-sm text-slate-900"
          >
            {item.scope === "buyer" && item.field === "client" ? (
              <>
                <span>{t("legal:missing.no_client_hint")}</span>
                {onAttachClient && (
                  <button type="button" className={cn(LINK_BUTTON_CLASS, "self-start")} onClick={onAttachClient}>
                    {t("legal:missing.choose_client")}
                  </button>
                )}
              </>
            ) : (
              <>
                <span>{legalItemLabel(item)}</span>
                {item.scope === "seller" && <SellerAction isOwner={isOwner} item={item} />}
                {onFocusTarget && <FocusAction item={item} onFocusTarget={onFocusTarget} />}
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
