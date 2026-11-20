import type { FirstRunChecklistDto, InstanceStatusDto, MissingLegalField } from "@kessel/shared";

// Décision d'affichage de la carte « Premiers pas » (D-14, D-15). Pure et testée : l'état de chaque étape
// vient uniquement du DTO de l'API, rien n'est coché à la main. Le masquage (U-07) est local au navigateur.

export type ChecklistStepKey = "legalIdentity" | "firstClient" | "firstProposalSent" | "firstInvoiceIssued";

export interface ChecklistStepView {
  key: ChecklistStepKey;
  label: string;
  done: boolean;
  /** Champs légaux manquants (première étape seulement, vide sinon). */
  missing: readonly MissingLegalField[];
  /** Texte d'aide fixe (absent pour l'identité légale, dont l'aide dépend des champs manquants et du rôle). */
  description: string | null;
  /** Lien d'action ; absent pour l'identité légale, dont le lien dépend du rôle. */
  action: { label: string; href: string } | null;
}

export type ChecklistView =
  | { kind: "none" }
  | { kind: "hidden-line" }
  | { kind: "card"; doneCount: number; steps: ChecklistStepView[]; instance: InstanceStatusDto | null };

const HIDDEN_KEY_PREFIX = "kessel.first-run-checklist.hidden.";

export function checklistHiddenKey(orgId: string): string {
  return `${HIDDEN_KEY_PREFIX}${orgId}`;
}

export function checklistView(dto: FirstRunChecklistDto, hidden: boolean): ChecklistView {
  if (dto.doneCount >= dto.total) return { kind: "none" };
  if (hidden) return { kind: "hidden-line" };

  const { legalIdentity, firstClient, firstProposalSent, firstInvoiceIssued } = dto.steps;
  const steps: ChecklistStepView[] = [
    {
      key: "legalIdentity",
      label: "Identité légale complète",
      done: legalIdentity.done,
      missing: legalIdentity.missing,
      description: null,
      action: null,
    },
    {
      key: "firstClient",
      label: "Créer votre premier client",
      done: firstClient.done,
      missing: [],
      description: "Un client est nécessaire pour émettre une facture.",
      action: { label: "Ajouter un client", href: "/organisations" },
    },
    {
      key: "firstProposalSent",
      label: "Envoyer votre première proposition",
      done: firstProposalSent.done,
      missing: [],
      description: "Créez une proposition depuis un deal, puis envoyez-la à votre client.",
      action: { label: "Voir les propositions", href: "/proposals" },
    },
    {
      key: "firstInvoiceIssued",
      label: "Émettre votre première facture",
      done: firstInvoiceIssued.done,
      missing: [],
      description: "Émettez une facture une fois l'identité légale complète.",
      action: { label: "Voir les factures", href: "/invoices" },
    },
  ];

  return { kind: "card", doneCount: dto.doneCount, steps, instance: dto.instance };
}
