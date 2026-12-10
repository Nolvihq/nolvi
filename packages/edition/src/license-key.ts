import { createPublicKey, verify, type KeyObject } from "node:crypto";
import type { VerifiedLicense } from "./ee-contract";

// Vérification hors ligne de la clé de licence (D6) : JWS compact `<en-tête>.<charge>.<signature>`, EdDSA (Ed25519),
// `node:crypto` seul. Aucun réseau, aucune lecture d'environnement : le jeton, la table des clés publiques et l'horloge
// viennent de l'appelant. La fonction ne lève jamais : tout refus est une valeur `{ ok: false, reason }`.
// Ne jamais journaliser le jeton ni un segment décodé : seuls la raison, le kid, le client et l'échéance sortent.
//
// En-tête : `{ alg: "EdDSA", kid, typ? }`. Charge : `{ v: 1, iss: "nolvi", sub, iat, exp, features }`, dates en secondes.

// Pire clé que le schéma autorise, en JSON compact : environ 7,6 Ko (client de 200 caractères de contrôle échappés,
// 64 fonctionnalités de 64 caractères). Le plafond la couvre ; il ne sert qu'à refuser une entrée démesurée avant tout décodage.
export const MAX_LICENSE_KEY_LENGTH = 8192;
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
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
// Plus grande date représentable par un Date (8,64e15 ms) en secondes : au-delà, toISOString lèverait dans le résolveur.
const MAX_TIMESTAMP_S = 8_640_000_000_000;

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

type Refusal = { readonly ok: false; readonly reason: LicenseRejectReason };
type Step<T> = { readonly ok: true; readonly value: T } | Refusal;

interface Claims {
  readonly sub: string;
  readonly iat: number;
  readonly exp: number;
  readonly features: readonly string[];
}

function reject(reason: LicenseRejectReason): Refusal {
  return { ok: false, reason };
}

/** Segment en base64url canonique : alphabet strict, et le ré-encodage rend le même texte (bourrage nul, pas de variante). */
function isCanonicalBase64url(segment: string): boolean {
  return BASE64URL_PATTERN.test(segment) && Buffer.from(segment, "base64url").toString("base64url") === segment;
}

function decodeJsonObject(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

/** En-tête : objet simple, sans `crit` (extensions critiques non gérées), algorithme exactement EdDSA. */
function readHeader(segment: string): Step<Record<string, unknown>> {
  const header = decodeJsonObject(segment);
  if (!header || hasOwn(header, "crit")) return reject("header");
  if (header.alg !== LICENSE_ALG) return reject("alg");
  return { ok: true, value: header };
}

/** Clé de la table pour le kid de l'en-tête. Kid hors motif, absent ou clé de table illisible ou non Ed25519 : `unknown-kid`. */
function readPublicKey(header: Record<string, unknown>, publicKeys: Readonly<Record<string, string>>): Step<{ kid: string; key: KeyObject }> {
  const kid = header.kid;
  // hasOwn : un kid « __proto__ » ou « constructor » ne doit jamais retrouver un membre hérité de la table.
  if (typeof kid !== "string" || !LICENSE_KID_PATTERN.test(kid) || !hasOwn(publicKeys, kid)) return reject("unknown-kid");
  const spki = publicKeys[kid];
  if (typeof spki !== "string") return reject("unknown-kid");
  try {
    const key = createPublicKey({ key: Buffer.from(spki, "base64"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ed25519" ? { ok: true, value: { kid, key } } : reject("unknown-kid");
  } catch {
    return reject("unknown-kid");
  }
}

function isSignatureValid(signingInput: string, signatureSegment: string, key: KeyObject): boolean {
  const signature = Buffer.from(signatureSegment, "base64url");
  if (signature.length !== ED25519_SIGNATURE_BYTES) return false;
  try {
    return verify(null, Buffer.from(signingInput), key, signature);
  } catch {
    return false;
  }
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TIMESTAMP_S;
}

function isFeatureList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_LICENSE_FEATURES &&
    value.every((item) => typeof item === "string" && LICENSE_FEATURE_PATTERN.test(item))
  );
}

function isSubject(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_LICENSE_SUBJECT_LENGTH;
}

/** Charge : v 1, émetteur nolvi, client, dates entières avec exp > iat, liste de fonctionnalités bornée. */
function readPayload(segment: string): Step<Claims> {
  const payload = decodeJsonObject(segment);
  if (!payload || payload.v !== LICENSE_PAYLOAD_VERSION || payload.iss !== LICENSE_ISSUER) return reject("payload");
  const { sub, iat, exp, features } = payload;
  if (!isSubject(sub) || !isTimestamp(iat) || !isTimestamp(exp) || exp <= iat || !isFeatureList(features)) return reject("payload");
  return { ok: true, value: { sub, iat, exp, features } };
}

/**
 * Fenêtre de validité avec la seule tolérance d'horloge : pas de période de grâce (D7).
 * Une horloge invalide (Invalid Date, getTime() vaut NaN) est refusée : les deux comparaisons seraient
 * fausses et la clé passerait sans aucun contrôle de date.
 */
function checkWindow({ iat, exp }: Claims, now: Date): Refusal | null {
  const time = now.getTime();
  if (!Number.isFinite(time)) return reject("not-yet-valid");
  if (time > exp * MS_PER_SECOND + LICENSE_CLOCK_SKEW_MS) return reject("expired");
  if (iat * MS_PER_SECOND - LICENSE_CLOCK_SKEW_MS > time) return reject("not-yet-valid");
  return null;
}

export function verifyLicenseKey(token: string, { publicKeys, now }: VerifyLicenseOptions): LicenseCheck {
  if (token.length > MAX_LICENSE_KEY_LENGTH) return reject("too-long");

  const segments = token.split(".");
  if (segments.length !== SEGMENT_COUNT || !segments.every(isCanonicalBase64url)) return reject("malformed");
  const [headerSegment, payloadSegment, signatureSegment] = segments as [string, string, string];

  const header = readHeader(headerSegment);
  if (!header.ok) return header;
  const found = readPublicKey(header.value, publicKeys);
  if (!found.ok) return found;
  if (!isSignatureValid(`${headerSegment}.${payloadSegment}`, signatureSegment, found.value.key)) return reject("signature");

  const claims = readPayload(payloadSegment);
  if (!claims.ok) return claims;
  const outOfWindow = checkWindow(claims.value, now);
  if (outOfWindow) return outOfWindow;

  const { sub, iat, exp, features } = claims.value;
  // Licence et liste figées : `readonly` n'existe qu'au niveau du type, et le code d'ee/ reçoit cet objet par `host.license`.
  const license: VerifiedLicense = Object.freeze({
    kid: found.value.kid,
    customer: sub,
    issuedAt: new Date(iat * MS_PER_SECOND),
    expiresAt: new Date(exp * MS_PER_SECOND),
    features: Object.freeze([...features]),
  });
  return { ok: true, license };
}
