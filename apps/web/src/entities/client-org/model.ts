import { z } from "zod";
import type { ClientOrgDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// Modèle de l'entité ClientOrg côté web (couche `entities`).
//
// Le TYPE vient du contrat partagé @kessel/shared (source de vérité unique — anti-drift front/back).
// Le SCHÉMA de validation est un miroir zod de `ClientOrgInput` (T-6-18 : validation UI en profondeur,
// autorité reste le DTO serveur). max(100) miroir @MaxLength(100) serveur.
// Messages zod : fonctions évaluées au parse, dans la langue active (une chaîne de module resterait figée à l'import).

export type ClientOrg = ClientOrgDto;

export const clientOrgFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("organisations:client_org.errors.name_required") })
    .max(100, { error: () => i18n.t("organisations:client_org.errors.name_max") }),
});

export type ClientOrgFormValues = z.infer<typeof clientOrgFormSchema>;
