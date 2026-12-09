import { createPublicKey, verify } from "node:crypto";
import type { VerifiedLicense } from "./ee-contract";

// Vérification hors ligne de la clé de licence (D6) : JWS compact `<en-tête>.<charge>.<signature>`, EdDSA (Ed25519),
// `node:crypto` seul. Aucun réseau, aucune lecture d'environnement : le jeton, la table des clés publiques et l'horloge
// viennent de l'appelant. La fonction ne lève jamais : tout refus est une valeur `{ ok: false, reason }`.
// Ne jamais journaliser le jeton ni un segment décodé : seuls la raison, le kid, le client et l'échéance sortent.

export const MAX_LICENSE_KEY_LENGTH = 4096;
export const LICENSE_CLOCK_SKEW_MS = 5 * 60 * 1000;
// Épinglé : l'algorithme n'est jamais déduit de l'en-tête (alg: none, confusion HS256).
export const LICENSE_ALG = "EdDSA";

// Format et schéma de la charge (D6). Conventions choisies ici, à confirmer par le propriétaire pour tout engagement contractuel.
export const LICENSE_ISSUER = "nolvi";
export const LICENSE_PAYLOAD_VERSION = 1;
export const ED25519_SIGNATURE_BYTES = 64;
export const LICENSE_KID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
export const MAX_LICENSE_SUBJECT_LENGTH = 200;
export const MAX_LICENSE_FEATURES = 64;
export const LICENSE_FEATURE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

const SEGMENT_COUNT = 3;
const MS_PER_SECOND = 1000;

export type LicenseRejectReason =
  | "too-long"
  | "malformed"
  | "header"
  | "alg"
  | "unknown-kid"
  | "signature"
  | "payload"
  | "expired"
  | "not-yet-valid";

export type LicenseCheck = { readonly ok: true; readonly license: VerifiedLicense } | { readonly ok: false; readonly reason: LicenseRejectReason };

export interface VerifyLicenseOptions {
  /** Clés publiques Ed25519 (SPKI DER, base64) par kid. */
  readonly publicKeys: Readonly<Record<string, string>>;
  readonly now: Date;
}

function reject(reason: LicenseRejectReason): LicenseCheck {
  return { ok: false, reason };
}

function decodeJsonObject(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Vrai signature Ed25519 de `signingInput`, faux sur toute erreur (clé de table cassée comprise). */
function isSignatureValid(signingInput: string, signature: string, spkiBase64: string): boolean | null {
  try {
    const key = createPublicKey({ key: Buffer.from(spkiBase64, "base64"), format: "der", type: "spki" });
    return verify(null, Buffer.from(signingInput), key, Buffer.from(signature, "base64url"));
  } catch {
    return null;
  }
}

export function verifyLicenseKey(token: string, { publicKeys, now }: VerifyLicenseOptions): LicenseCheck {
  if (token.length > MAX_LICENSE_KEY_LENGTH) return reject("too-long");

  const segments = token.split(".");
  if (segments.length !== SEGMENT_COUNT || segments.some((segment) => segment === "")) return reject("malformed");
  const [headerSegment, payloadSegment, signatureSegment] = segments as [string, string, string];

  const header = decodeJsonObject(headerSegment);
  if (!header) return reject("header");
  if (header.alg !== LICENSE_ALG) return reject("alg");

  const kid = header.kid;
  // hasOwnProperty : un kid « __proto__ » ou « constructor » ne doit jamais retrouver un membre hérité de la table.
  if (typeof kid !== "string" || !Object.prototype.hasOwnProperty.call(publicKeys, kid)) return reject("unknown-kid");
  const spki = publicKeys[kid];
  if (typeof spki !== "string") return reject("unknown-kid");

  const valid = isSignatureValid(`${headerSegment}.${payloadSegment}`, signatureSegment, spki);
  // Une entrée de table illisible équivaut à un kid inconnu, jamais à une exception.
  if (valid === null) return reject("unknown-kid");
  if (!valid) return reject("signature");

  const payload = decodeJsonObject(payloadSegment);
  if (!payload) return reject("payload");
  const { sub, iat, exp, features } = payload;
  if (typeof sub !== "string" || sub === "" || !isFiniteNumber(iat) || !isFiniteNumber(exp) || !isStringArray(features)) {
    return reject("payload");
  }

  if (now.getTime() > exp * MS_PER_SECOND + LICENSE_CLOCK_SKEW_MS) return reject("expired");

  return {
    ok: true,
    license: {
      kid,
      customer: sub,
      issuedAt: new Date(iat * MS_PER_SECOND),
      expiresAt: new Date(exp * MS_PER_SECOND),
      features,
    },
  };
}
