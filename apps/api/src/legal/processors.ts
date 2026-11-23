import type { InstanceConfig, ProcessorDto, ProcessorKey } from "@kessel/shared";

interface ProcessorDefaults {
  name: (config: InstanceConfig) => string | null;
  role: string;
}

const DEFAULTS: Record<ProcessorKey, ProcessorDefaults> = {
  hosting: { name: () => null, role: "Hébergement de l'instance" },
  smtp: { name: () => null, role: "Envoi des emails" },
  stripe: { name: () => "Stripe", role: "Paiement en ligne des factures et acomptes" },
  // Jamais de nom de marque déduit : PROCESSOR_AI_NAME déclaré, sinon « Non renseigné » côté web (D-17).
  ai: { name: () => null, role: "Génération de propositions par IA" },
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
 * côté web).
 */
export function buildProcessors(config: InstanceConfig): ProcessorDto[] {
  return PROCESSOR_ORDER.filter((key) => isPresent(config, key)).map((key) => {
    const declared = config.processors[key];
    return {
      key,
      name: declared.name ?? DEFAULTS[key].name(config),
      role: declared.role ?? DEFAULTS[key].role,
      country: declared.country,
    };
  });
}
