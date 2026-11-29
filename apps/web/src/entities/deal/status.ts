import { type DealStatus } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// DEAL_STATUS_META — SOURCE UNIQUE du mapping statut -> (label FR + classes badge), 02-UI-SPEC §Status badge.
// Réutilisé partout : badge de la table, Select statut du Dialog, labels des Tabs de filtre.
// Les classes `badge` sont la SEULE introduction de hue du design (les Tabs restent neutres).
// Les libellés sont des getters : la langue est lue à chaque lecture, jamais à l'import (I18N-01).
// L'enum reste stable à 4 valeurs (phases 5/6 en dépendent : DELIV-04 -> WON, AI-01 lit WON/LOST).
export const DEAL_STATUS_META: Record<DealStatus, { label: string; badge: string }> = {
  LEAD: {
    get label() {
      return i18n.t("crm:deal_status.lead");
    },
    badge: "bg-slate-100 text-slate-700",
  },
  PROPOSAL_SENT: {
    get label() {
      return i18n.t("crm:deal_status.proposal_sent");
    },
    badge: "bg-blue-100 text-blue-700",
  },
  WON: {
    get label() {
      return i18n.t("crm:deal_status.won");
    },
    badge: "bg-green-100 text-green-700",
  },
  LOST: {
    get label() {
      return i18n.t("crm:deal_status.lost");
    },
    badge: "bg-red-100 text-red-700",
  },
};
