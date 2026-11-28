import type { TransmissionNotApplicableReason } from "@kessel/shared";

// Périmètre de la transmission automatique à la PA (D-08) : le B2B domestique, c'est-à-dire un acheteur
// français identifié par un SIREN (9 chiffres) ou un SIRET (14), qui n'est pas une entité publique. Tout le reste
// porterait un régime fiscal faux (e-reporting pour un particulier ou un acheteur étranger, B2G pour le public)
// et n'est donc jamais mis en file. Exception D-14 : un acheteur public entre dans le périmètre quand la PA
// déclare savoir router le B2G (supportsB2G). Fonction pure : elle ne lit que l'instantané acheteur figé à l'émission.

export type TransmissionScope = { inScope: true } | { inScope: false; reason: TransmissionNotApplicableReason };

export interface TransmissionScopeBuyer {
  siren: string | null;
  isPublicEntity: boolean;
  country: string;
}

export interface TransmissionScopeInput {
  buyer: TransmissionScopeBuyer | null;
  // Avoir qui corrige une facture dont la transmission est REJECTED ou REFUSED (A-22, à confirmer par un comptable).
  correctsRejectedOrRefused: boolean;
  // Avoir qui corrige une facture en échec FAILED que la PA n'a jamais acceptée (identifiant PA nul, A-22).
  // Obligatoire pour qu'aucun appelant n'oublie la règle A-22 (06 POSTFIX L3).
  correctsUnaccepted: boolean;
  // Capacité B2G de la PA (D-14) : faux (défaut) garde l'acheteur public hors périmètre, vrai l'y laisse (SIRET exigé).
  supportsB2G?: boolean;
}

const FRANCE = "FR";
const SIREN_OR_SIRET = /^(\d{9}|\d{14})$/;

export function classifyTransmissionScope(input: TransmissionScopeInput): TransmissionScope {
  const { buyer, correctsRejectedOrRefused, correctsUnaccepted, supportsB2G = false } = input;
  if (buyer === null) return { inScope: false, reason: "PRIVATE_BUYER" };
  if (buyer.country.trim().toUpperCase() !== FRANCE) return { inScope: false, reason: "FOREIGN_BUYER" };
  if (buyer.isPublicEntity && !supportsB2G) return { inScope: false, reason: "PUBLIC_ENTITY" };
  if (buyer.siren === null || !SIREN_OR_SIRET.test(buyer.siren.trim())) {
    return { inScope: false, reason: "PRIVATE_BUYER" };
  }
  if (correctsRejectedOrRefused) return { inScope: false, reason: "CORRECTS_REJECTED_OR_REFUSED" };
  if (correctsUnaccepted) return { inScope: false, reason: "CORRECTS_UNACCEPTED" };
  return { inScope: true };
}
