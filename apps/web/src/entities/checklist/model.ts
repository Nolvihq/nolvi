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

export type InstanceLineKey = "smtp" | "stripe" | "ai" | "publicUrl";

export interface InstanceLine {
  key: InstanceLineKey;
  /** true : service configuré (icône verte) ; false : point d'attention (icône ambre). */
  ok: boolean;
  text: string;
}

// Bloc « Instance » (U-04) : ordre SMTP, Stripe, IA, puis l'URL publique seulement si elle pointe vers localhost.
// Ces lignes n'entrent pas dans le décompte « n sur 4 ».
/** Ligne IA du bloc Instance : fournisseur, modèle et statut de test renvoyés par l'API (D-15). */
export function instanceAiLine(ai: InstanceStatusDto["ai"]): string {
  if (!ai.configured) return "IA non configurée : la génération de propositions par IA est indisponible.";
  const status = ai.modelStatus === "tested" ? "Modèle testé par le projet." : "Modèle non testé.";
  return `IA : configurée (${ai.provider}, ${ai.model}). ${status}`;
}

export function instanceLines(instance: InstanceStatusDto): InstanceLine[] {
  const lines: InstanceLine[] = [
    {
      key: "smtp",
      ok: instance.smtp,
      text: instance.smtp
        ? "Email (SMTP) : configuré."
        : "Email (SMTP) non configuré : pas de vérification d'email, pas de réinitialisation par email, pas d'export mensuel des factures.",
    },
    {
      key: "stripe",
      ok: instance.stripe,
      text: instance.stripe
        ? "Paiement (Stripe) : configuré."
        : "Paiement (Stripe) non configuré : les liens de paiement ne sont pas disponibles.",
    },
    {
      key: "ai",
      ok: instance.ai.configured,
      text: instanceAiLine(instance.ai),
    },
  ];
  if (instance.publicUrlIsLocal) {
    lines.push({
      key: "publicUrl",
      ok: false,
      text: "L'URL publique de l'instance pointe vers localhost : les liens des emails ne fonctionneront pas depuis une autre machine.",
    });
  }
  return lines;
}
