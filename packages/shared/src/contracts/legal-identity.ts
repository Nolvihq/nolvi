// Identité légale requise à l'émission d'une facture (Phase 6 v1.2, D-08/D-09).
// Règle pure, source unique API (autorité) + web (checklist). TypeScript pur, sans import (FOUND-05).
// FX-03/D-GAP-03 : un Factur-X FAILED pour donnée manquante est définitif, d'où le blocage
// en amont de l'émission plutôt qu'une correction après coup.

export type LegalScope = "seller" | "buyer";

export type LegalField =
  | "siren"
  | "legalStreet"
  | "legalPostalCode"
  | "legalCity"
  | "legalCountry"
  | "client"
  | "street"
  | "postalCode"
  | "city"
  | "country";

export interface MissingLegalField {
  scope: LegalScope;
  field: LegalField;
}

export interface SellerLegalIdentity {
  siren?: string | null;
  legalStreet?: string | null;
  legalPostalCode?: string | null;
  legalCity?: string | null;
  legalCountry?: string | null;
}

export interface BuyerLegalIdentity {
  siren?: string | null;
  country?: string | null;
  street?: string | null;
  postalCode?: string | null;
  city?: string | null;
}

/** Code d'erreur stable du 400 renvoyé par l'API quand l'identité est incomplète. */
export const LEGAL_IDENTITY_INCOMPLETE = "LEGAL_IDENTITY_INCOMPLETE" as const;

export interface LegalIdentityIncompleteBody {
  statusCode: 400;
  error: string;
  message: string;
  code: typeof LEGAL_IDENTITY_INCOMPLETE;
  missing: MissingLegalField[];
}

/** Pays par défaut côté DB quand l'acheteur n'en précise pas. */
export const DEFAULT_LEGAL_COUNTRY = "FR";

/** Valeurs (en majuscules) désignant la France dans le champ pays de l'acheteur (ISO 2, ISO 3, libellé). */
const FRENCH_COUNTRY_ALIASES: ReadonlySet<string> = new Set([DEFAULT_LEGAL_COUNTRY, "FRA", "FRANCE"]);

const SELLER_FIELDS = [
  "siren",
  "legalStreet",
  "legalPostalCode",
  "legalCity",
  "legalCountry",
] as const satisfies readonly (keyof SellerLegalIdentity)[];

const BUYER_ADDRESS_FIELDS = [
  "street",
  "postalCode",
  "city",
  "country",
] as const satisfies readonly (keyof BuyerLegalIdentity)[];

function isBlank(value: string | null | undefined): boolean {
  return value == null || value.trim() === "";
}

/**
 * Liste les champs d'identité légale manquants pour émettre une facture.
 * Vendeur : 5 champs. Acheteur : 4 champs d'adresse, plus SIREN si le pays est FR
 * (pays vide ou null traité comme FR). Absence de client : un seul manquant `client`.
 */
export function computeLegalChecklist(
  org: SellerLegalIdentity | null,
  client: BuyerLegalIdentity | null,
): MissingLegalField[] {
  const missing: MissingLegalField[] = [];

  for (const field of SELLER_FIELDS) {
    if (isBlank(org?.[field])) missing.push({ scope: "seller", field });
  }

  if (client === null) {
    missing.push({ scope: "buyer", field: "client" });
    return missing;
  }

  for (const field of BUYER_ADDRESS_FIELDS) {
    if (isBlank(client[field])) missing.push({ scope: "buyer", field });
  }

  // WR-09 : un acheteur français saisi "France" ou "FRA" reste soumis à l'exigence SIREN.
  const country = isBlank(client.country) ? DEFAULT_LEGAL_COUNTRY : client.country!.trim().toUpperCase();
  const isFrench = FRENCH_COUNTRY_ALIASES.has(country);
  if (isFrench && isBlank(client.siren)) {
    missing.push({ scope: "buyer", field: "siren" });
  }

  return missing;
}
