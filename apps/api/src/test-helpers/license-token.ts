import { generateKeyPairSync, sign as signBytes } from "node:crypto";

// Aide de test UNIQUEMENT, jamais importée par du code de production : fabrique des clés de licence signées avec une paire
// Ed25519 éphémère générée à l'exécution. Aucun jeton, aucune clé privée ni PEM littéral dans le dépôt (gitleaks).
// Nom volontairement hors `.spec.ts` : fichier d'aide, pas une suite.

const DEFAULT_KID = "test-kid";
const SECONDS_PER_DAY = 86_400;
const MS_PER_SECOND = 1000;

export interface LicenseSigner {
  readonly kid: string;
  /** Table des clés publiques (SPKI DER en base64) à passer à verifyLicenseKey ou à resolveEeModule. */
  readonly publicKeys: Readonly<Record<string, string>>;
  /** Jeton signé. Une surcharge à `undefined` retire le champ ; les valeurs par défaut décrivent une clé valide 1 jour. */
  sign(payloadOverrides?: Readonly<Record<string, unknown>>, headerOverrides?: Readonly<Record<string, unknown>>): string;
}

function encodeSegment(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function createLicenseSigner({ kid = DEFAULT_KID }: { readonly kid?: string } = {}): LicenseSigner {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeys = { [kid]: publicKey.export({ type: "spki", format: "der" }).toString("base64") };

  return {
    kid,
    publicKeys,
    sign(payloadOverrides = {}, headerOverrides = {}) {
      const nowS = Math.floor(Date.now() / MS_PER_SECOND);
      const header = { alg: "EdDSA", kid, ...headerOverrides };
      const payload = { v: 1, iss: "nolvi", sub: "Acme", iat: nowS, exp: nowS + SECONDS_PER_DAY, features: [], ...payloadOverrides };
      const signingInput = `${encodeSegment(header)}.${encodeSegment(payload)}`;
      return `${signingInput}.${signBytes(null, Buffer.from(signingInput), privateKey).toString("base64url")}`;
    },
  };
}
