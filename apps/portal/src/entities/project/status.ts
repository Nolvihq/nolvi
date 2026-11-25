import { type ProjectStatus } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// PROJECT_STATUS_META — SOURCE UNIQUE du mapping statut -> (label traduit + classes badge), 04-UI-SPEC
// §Color. Copié verbatim depuis apps/web/src/entities/project/status.ts.
// Le label est un getter : il se résout à la lecture dans la langue active, jamais à l'import.
export const PROJECT_STATUS_META: Record<ProjectStatus, { readonly label: string; badge: string }> = {
  ACTIVE: {
    get label() {
      return i18n.t("portal:project.status.active");
    },
    badge: "bg-blue-100 text-blue-700",
  },
  COMPLETED: {
    get label() {
      return i18n.t("portal:project.status.completed");
    },
    badge: "bg-green-100 text-green-700",
  },
  CANCELLED: {
    get label() {
      return i18n.t("portal:project.status.cancelled");
    },
    badge: "bg-red-100 text-red-700",
  },
};
