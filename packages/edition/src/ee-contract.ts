import type { DynamicModule } from "@nestjs/common";

// Point d'extension que l'édition libre expose à ee/ (D5). Une seule porte d'entrée (EeEntry), un seul objet hôte
// (EeHost) : pas de registre de plugins. ee/ implémente ce contrat, le libre ne l'importe jamais.

export type EditionLogLevel = "info" | "warn";

/** Licence dont la signature a été vérifiée hors ligne (D6). */
export interface VerifiedLicense {
  readonly kid: string;
  readonly customer: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly features: readonly string[];
}

/** Ce que le libre met à disposition d'ee. Sans accès base pour l'instant : on l'élargit avec la première fonction payante. */
export interface EeHost {
  readonly license: VerifiedLicense;
  log(level: EditionLogLevel, message: string): void;
}

export interface EeEntry {
  createModule(host: EeHost): DynamicModule;
}

export function isEeEntry(value: unknown): value is EeEntry {
  return typeof value === "object" && value !== null && typeof (value as { createModule?: unknown }).createModule === "function";
}
