import type { ProposalStatus } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// PROPOSAL_STATUS_META — SOURCE UNIQUE du mapping statut -> (label traduit + classes badge), 04-UI-SPEC
// §Color. Copié verbatim depuis apps/web/src/entities/proposal/status.ts.
// L'alias @kessel/shared est résolu dans apps/portal/vite.config.ts (Plan 01).
// Le label est un getter : il se résout à la lecture dans la langue active, jamais à l'import.
export const PROPOSAL_STATUS_META: Record<ProposalStatus, { readonly label: string; badge: string }> = {
  DRAFT: {
    get label() {
      return i18n.t("portal:proposal.status.draft");
    },
    badge: "bg-slate-100 text-slate-700",
  },
  SENT: {
    get label() {
      return i18n.t("portal:proposal.status.sent");
    },
    badge: "bg-blue-100 text-blue-700",
  },
  SIGNED: {
    get label() {
      return i18n.t("portal:proposal.status.signed");
    },
    badge: "bg-green-100 text-green-700",
  },
};
