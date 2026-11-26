import { z } from "zod";
import {
  ACTIVITY_TYPE_VALUES,
  type ActivityType,
  type DealActivityDto,
} from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// Modèle de l'entité DealActivity côté web (couche `entities`).
// Re-exporte les types partagés @kessel/shared + expose le schéma zod de validation
// du formulaire d'ajout d'activité (miroir des contraintes du DTO serveur Plan 03).

export type { DealActivityDto, ActivityType };
export { ACTIVITY_TYPE_VALUES };

// activityFormSchema — validation côté web (miroir CreateActivityDto serveur).
// T-6-17 : content borné à max 5000 caractères (mirror DTO @MaxLength(5000)).
// Messages zod : fonctions évaluées au parse, dans la langue active (une chaîne de module resterait figée à l'import).
export const activityFormSchema = z.object({
  type: z.enum(ACTIVITY_TYPE_VALUES as [ActivityType, ...ActivityType[]]),
  content: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("crm:activity.errors.content_required") })
    .max(5000, { error: () => i18n.t("crm:activity.errors.content_max") }),
});

// Libellé d'un type d'activité, lu à l'appel (langue active).
export function activityTypeLabel(type: ActivityType): string {
  switch (type) {
    case "NOTE":
      return i18n.t("crm:activity.types.note");
    case "CALL":
      return i18n.t("crm:activity.types.call");
    case "EMAIL":
      return i18n.t("crm:activity.types.email");
    case "MEETING":
      return i18n.t("crm:activity.types.meeting");
  }
}

export type ActivityFormValues = z.output<typeof activityFormSchema>;
export type ActivityFormInput = z.input<typeof activityFormSchema>;
