import { createHmac } from "node:crypto";
import { createChallenge, verifySolution, type Challenge, type Solution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";

// Captcha ALTCHA auto-hébergé (ONB-03, D-10) : preuve de travail PBKDF2 vérifiée localement. Aucun appel
// réseau : on n'utilise JAMAIS verifyServerSignature / verifyServer d'altcha-lib (ALTCHA Sentinel, tiers).
// Format de la charge utile du widget altcha@3.5.0 (constaté, hypothèse A4) :
//   base64(JSON({ challenge: { parameters, signature }, solution: { counter, derivedKey, time } })).

export const ALTCHA_CHALLENGE_TTL_SECONDS = 300;

const ALGORITHM = "PBKDF2/SHA-256";
const COST = 5000;
const MS_PER_SECOND = 1000;
const MAX_PAYLOAD_LENGTH = 8192;
const MAX_USED_ENTRIES = 10_000;
const SECRET_DERIVATION_LABEL = "altcha";

// Signatures de défis déjà consommées → expiration (ms). Une solution est à usage unique jusqu'à l'expiration
// de son défi ; passé ce délai, la vérification d'expiration refuse déjà la charge. Mémoire du process : une
// seule instance par client (remise à zéro au redémarrage acceptée, le défi vit 5 minutes).
const usedSignatures = new Map<string, number>();

/** Secret HMAC des défis : HMAC-SHA256(BETTER_AUTH_SECRET, "altcha"), aucune variable obligatoire de plus. */
export function deriveAltchaSecret(betterAuthSecret: string): string {
  if (betterAuthSecret.length === 0) throw new Error("BETTER_AUTH_SECRET est vide : secret ALTCHA non dérivable.");
  return createHmac("sha256", betterAuthSecret).update(SECRET_DERIVATION_LABEL).digest("hex");
}

/** Secret ALTCHA de l'instance d'après l'env, ou null si BETTER_AUTH_SECRET manque (le captcha échoue alors fermé). */
export function altchaSecretFromEnv(env: Record<string, string | undefined>): string | null {
  const base = env.BETTER_AUTH_SECRET;
  return base ? deriveAltchaSecret(base) : null;
}

/** Vide la mémoire anti-rejeu (isolation des specs). */
export function resetAltchaReplayStore(): void {
  usedSignatures.clear();
}

/** Défi signé, expirant 5 minutes après `now`. */
export async function createAltchaChallenge(secret: string, now: Date = new Date()): Promise<object> {
  return createChallenge({
    algorithm: ALGORITHM,
    cost: COST,
    deriveKey,
    hmacSignatureSecret: secret,
    expiresAt: new Date(now.getTime() + ALTCHA_CHALLENGE_TTL_SECONDS * MS_PER_SECOND),
  });
}

interface DecodedPayload {
  challenge: Challenge;
  solution: Solution;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Décodage défensif : base64 → JSON → forme { challenge: { parameters, signature }, solution }.
function decodePayload(payload: string): DecodedPayload | null {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord(json) || !isRecord(json.challenge) || !isRecord(json.solution)) return null;
  if (!isRecord(json.challenge.parameters)) return null;
  return { challenge: json.challenge as unknown as Challenge, solution: json.solution as unknown as Solution };
}

function pruneExpired(nowMs: number): void {
  for (const [signature, expiresAtMs] of usedSignatures) {
    if (expiresAtMs <= nowMs) usedSignatures.delete(signature);
  }
}

// Marque la signature consommée. Synchrone : entre le test `has` et le `set` aucune attente, donc deux
// vérifications concurrentes de la même charge ne passent pas toutes les deux. Registre plein après purge des
// entrées expirées : échec fermé. Évincer une signature encore valide la rendrait rejouable.
function consume(signature: string, expiresAtMs: number, nowMs: number, maxEntries: number): boolean {
  if (usedSignatures.has(signature)) return false;
  if (usedSignatures.size >= maxEntries) {
    pruneExpired(nowMs);
    if (usedSignatures.size >= maxEntries) return false;
  }
  usedSignatures.set(signature, expiresAtMs);
  return true;
}

/** Vrai seulement pour une solution valide, non expirée et jamais vue. Ne lève jamais : toute anomalie = faux. */
export async function verifyAltchaPayload(
  payload: unknown,
  secret: string,
  now: Date = new Date(),
  maxUsedEntries: number = MAX_USED_ENTRIES,
): Promise<boolean> {
  if (typeof payload !== "string" || payload.length === 0 || payload.length > MAX_PAYLOAD_LENGTH) return false;
  try {
    const parsed = decodePayload(payload);
    if (parsed === null) return false;
    const { challenge, solution } = parsed;
    const expiresAt = challenge.parameters.expiresAt;
    const signature = challenge.signature;
    if (typeof expiresAt !== "number" || typeof signature !== "string") return false;
    const nowMs = now.getTime();
    const expiresAtMs = expiresAt * MS_PER_SECOND;
    if (expiresAtMs <= nowMs) return false;
    if (usedSignatures.has(signature)) return false;

    const result = await verifySolution({ challenge, solution, deriveKey, hmacSignatureSecret: secret });
    if (!result.verified || result.expired || result.invalidSignature || result.invalidSolution) return false;
    return consume(signature, expiresAtMs, nowMs, maxUsedEntries);
  } catch {
    return false;
  }
}
