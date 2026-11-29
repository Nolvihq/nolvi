import type { FirstRunChecklistDto, InstanceStatusDto, MissingLegalField } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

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
      label: i18n.t("onboarding:checklist.steps.legal_identity.title"),
      done: legalIdentity.done,
      missing: legalIdentity.missing,
      description: null,
      action: null,
    },
    {
      key: "firstClient",
      label: i18n.t("onboarding:checklist.steps.first_client.title"),
      done: firstClient.done,
      missing: [],
      description: i18n.t("onboarding:checklist.steps.first_client.body"),
      action: { label: i18n.t("onboarding:checklist.steps.first_client.cta"), href: "/organisations" },
    },
    {
      key: "firstProposalSent",
      label: i18n.t("onboarding:checklist.steps.first_proposal_sent.title"),
      done: firstProposalSent.done,
      missing: [],
      description: i18n.t("onboarding:checklist.steps.first_proposal_sent.body"),
      action: { label: i18n.t("onboarding:checklist.steps.first_proposal_sent.cta"), href: "/proposals" },
    },
    {
      key: "firstInvoiceIssued",
      label: i18n.t("onboarding:checklist.steps.first_invoice_issued.title"),
      done: firstInvoiceIssued.done,
      missing: [],
      description: i18n.t("onboarding:checklist.steps.first_invoice_issued.body"),
      action: { label: i18n.t("onboarding:checklist.steps.first_invoice_issued.cta"), href: "/invoices" },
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
  if (!ai.configured) return i18n.t("onboarding:checklist.instance.ai_missing");
  const status =
    ai.modelStatus === "tested"
      ? i18n.t("onboarding:checklist.instance.ai_model_tested")
      : i18n.t("onboarding:checklist.instance.ai_model_untested");
  return i18n.t("onboarding:checklist.instance.ai_configured", { provider: ai.provider, model: ai.model, status });
}

export function instanceLines(instance: InstanceStatusDto): InstanceLine[] {
  const lines: InstanceLine[] = [
    {
      key: "smtp",
      ok: instance.smtp,
      text: instance.smtp
        ? i18n.t("onboarding:checklist.instance.smtp_ok")
        : i18n.t("onboarding:checklist.instance.smtp_missing"),
    },
    {
      key: "stripe",
      ok: instance.stripe,
      text: instance.stripe
        ? i18n.t("onboarding:checklist.instance.stripe_ok")
        : i18n.t("onboarding:checklist.instance.stripe_missing"),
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
      text: i18n.t("onboarding:checklist.instance.public_url_local"),
    });
  }
  return lines;
}
