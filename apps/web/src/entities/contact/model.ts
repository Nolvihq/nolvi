import { z } from "zod";
import type { ContactDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";

// Modèle de l'entité Contact côté web (couche `entities`).
//
// Le TYPE vient du contrat partagé @kessel/shared (source de vérité unique — pas de re-déclaration,
// anti-drift front/back). Le SCHÉMA de validation est un miroir zod de `ContactInput` (le web utilise
// zod, jamais class-validator qui est runtime Node). La validation web = UX + défense en profondeur ;
// la frontière d'autorité reste le DTO serveur (T-2-input).

export type Contact = ContactDto;

// Messages zod : fonctions évaluées au parse, dans la langue active (une chaîne de module resterait figée à l'import).
export const contactFormSchema = z.object({
  name: z.string().trim().min(1, { error: () => i18n.t("crm:contact.errors.name_required") }),
  email: z.string().trim().email({ error: () => i18n.t("crm:contact.errors.email_invalid") }),
  organizationName: z.string().trim().optional(),
  // CRM-06 : rattachement optionnel à une organisation cliente (null = détacher)
  clientOrgId: z.string().uuid().nullable().optional(),
});

export type ContactFormValues = z.infer<typeof contactFormSchema>;
