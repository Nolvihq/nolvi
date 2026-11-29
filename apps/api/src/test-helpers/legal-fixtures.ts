import type { TestApp } from "./time-fixtures";

// Fixtures identité légale (vendeur + acheteur) pour les e2e d'émission — vraie base, aucun mock.
// Nom hors `.spec.ts` : fichier d'aide.

/** SIREN valide Luhn. */
export const ISSUABLE_SIREN = "552100554";

/** SIRET valide Luhn (SIREN 552100554) pour l'identité vendeur (D-01). */
export const ISSUABLE_SIRET = "55210055400005";

/** Numéro de TVA français valide de ISSUABLE_SIREN. */
export const ISSUABLE_VAT_NUMBER = "FR96552100554";

/** Complète l'identité légale vendeur de l'org pour que l'émission soit autorisée (D-08). */
export async function seedIssuableIdentity(app: TestApp, orgId: string): Promise<void> {
  await app.basePrisma.organization.update({
    where: { id: orgId },
    data: {
      siret: ISSUABLE_SIRET,
      legalStreet: "12 rue de la Paix",
      legalPostalCode: "75002",
      legalCity: "Paris",
      legalCountry: "FR",
      // TVA intracommunautaire valide du SIREN : clé (12 + 3 x (552100554 mod 97)) mod 97 = 96. Exigée sous régime NORMAL.
      vatNumber: ISSUABLE_VAT_NUMBER,
    },
  });
}

export interface ClientOverrides {
  name: string;
  siren: string | null;
  country: string;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  isPublicEntity: boolean;
  routingAddress: string | null;
}

/** Crée un client complet (émettable) dans l'org ; retourne son id. */
export async function createIssuableClient(
  app: TestApp,
  orgId: string,
  overrides: Partial<ClientOverrides> = {},
): Promise<string> {
  const client = await app.basePrisma.clientOrg.create({
    data: {
      orgId,
      name: "Client Factur",
      siren: ISSUABLE_SIREN,
      country: "FR",
      street: "1 avenue des Clients",
      postalCode: "69001",
      city: "Lyon",
      ...overrides,
    },
  });
  return client.id;
}
