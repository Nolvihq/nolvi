import type { InstanceConfig, ProcessorDto, ProcessorKey } from "@kessel/shared";
import type { ApiLocale } from "../i18n/locale";

interface ProcessorDefaults {
  name: (config: InstanceConfig) => string | null;
  role: Record<ApiLocale, string>;
}

const DEFAULTS: Record<ProcessorKey, ProcessorDefaults> = {
  hosting: { name: () => null, role: { fr: "Hébergement de l'instance", en: "Hosting of the instance" } },
  smtp: { name: () => null, role: { fr: "Envoi des emails", en: "Sending emails" } },
  stripe: {
    name: () => "Stripe",
    role: { fr: "Paiement en ligne des factures et acomptes", en: "Online payment of invoices and deposits" },
  },
  // Jamais de nom de marque déduit : PROCESSOR_AI_NAME déclaré, sinon « Non renseigné » côté web (D-17).
  ai: { name: () => null, role: { fr: "Génération de propositions par IA", en: "AI proposal generation" } },
};

function isPresent(config: InstanceConfig, key: ProcessorKey): boolean {
  switch (key) {
    case "hosting":
      return true;
    case "smtp":
      return config.smtpConfigured;
    case "stripe":
      return config.stripeConfigured;
    case "ai":
      return config.aiConfigured;
  }
}

// Ordre fixe de l'affichage public : hébergeur, email, paiement, IA (D-24).
const PROCESSOR_ORDER: readonly ProcessorKey[] = ["hosting", "smtp", "stripe", "ai"];

/**
 * Sous-traitants réellement actifs de l'instance, dérivés de la config (D-24) : jamais déclarés à la main.
 * Une valeur PROCESSOR_* non blanche remplace le défaut ; le pays non déclaré reste null (« Non renseigné »
 * côté web). Le rôle par défaut suit la langue de la requête ; un rôle déclaré par l'opérateur est servi tel quel.
 */
export function buildProcessors(config: InstanceConfig, locale: ApiLocale = "fr"): ProcessorDto[] {
  return PROCESSOR_ORDER.filter((key) => isPresent(config, key)).map((key) => {
    const declared = config.processors[key];
    return {
      key,
      name: declared.name ?? DEFAULTS[key].name(config),
      role: declared.role ?? DEFAULTS[key].role[locale],
      country: declared.country,
    };
  });
}
