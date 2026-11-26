import { type ProjectStatus } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// PROJECT_STATUS_META — SOURCE UNIQUE du mapping statut -> (label + classes badge), 02-UI-SPEC §Color.
// Réutilisé partout : badge de la table projets, badge du détail, ProjectStatusControl, onglet Projets de la rentabilité.
// Les classes `badge` sont la SEULE introduction de hue du design (tout le reste est slate).
// Transitions : ACTIVE→COMPLETED|CANCELLED seulement, sans retour arrière (CONTEXT.md).
// Les libellés sont des getters : la langue est lue à chaque lecture, jamais à l'import (I18N-01).
export const PROJECT_STATUS_META: Record<ProjectStatus, { label: string; badge: string }> = {
  ACTIVE: {
    get label() {
      return i18n.t("projects:status.active");
    },
    badge: "bg-blue-100 text-blue-700",
  },
  COMPLETED: {
    get label() {
      return i18n.t("projects:status.completed");
    },
    badge: "bg-green-100 text-green-700",
  },
  CANCELLED: {
    get label() {
      return i18n.t("projects:status.cancelled");
    },
    badge: "bg-red-100 text-red-700",
  },
};
