import { timingSafeEqual } from "node:crypto";
import { derivePaymentToken, hashPaymentToken } from "@kessel/payments";

// Trousseau de secrets des liens de paiement (PROD-02, D-05).
// Le trousseau ne sert qu'au RÉ-AFFICHAGE d'un lien déjà émis : la vérification publique se fait par
// empreinte stockée (Payment.paymentTokenHash) et ne dépend d'aucun secret. Chaque Payment porte le kid du
// secret qui l'a signé ; après rotation, l'ancien secret reste dans PAYMENT_LINK_SECRET_PREVIOUS.

export const LEGACY_KID = "legacy";
const DEFAULT_KID = "v1";
const KID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

export interface Keyring {
  currentKid: string;
  secrets: ReadonlyMap<string, string>;
  usedLegacyFallback: boolean;
}

// Valeur vide ou blanche = absente (`${VAR:-}` de compose, `VAR=` de .env.example).
function present(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

// Format `kid:secret,kid:secret` ; le secret peut contenir ':' (coupe au premier). Entrées invalides ignorées.
function parsePrevious(raw: string | undefined): Array<[string, string]> {
  const value = present(raw);
  if (!value) return [];
  const entries: Array<[string, string]> = [];
  for (const part of value.split(",")) {
    const sep = part.indexOf(":");
    if (sep <= 0) continue;
    const kid = part.slice(0, sep).trim();
    const secret = part.slice(sep + 1);
    if (!KID_PATTERN.test(kid) || kid === LEGACY_KID || !secret) continue;
    entries.push([kid, secret]);
  }
  return entries;
}

export function buildKeyring(env: NodeJS.ProcessEnv): Keyring {
  const legacy = present(env.BETTER_AUTH_SECRET);
  if (!legacy) {
    throw new Error("BETTER_AUTH_SECRET manquant : lien de paiement indisponible");
  }
  const secrets = new Map<string, string>();
  for (const [kid, secret] of parsePrevious(env.PAYMENT_LINK_SECRET_PREVIOUS)) {
    secrets.set(kid, secret);
  }
  secrets.set(LEGACY_KID, legacy);

  const dedicated = present(env.PAYMENT_LINK_SECRET);
  if (!dedicated) {
    return { currentKid: LEGACY_KID, secrets, usedLegacyFallback: true };
  }
  const currentKid = present(env.PAYMENT_LINK_KID)?.trim() ?? DEFAULT_KID;
  secrets.set(currentKid, dedicated);
  return { currentKid, secrets, usedLegacyFallback: false };
}

export function currentSecret(keyring: Keyring): string {
  const secret = keyring.secrets.get(keyring.currentKid);
  if (!secret) throw new Error("Secret courant des liens de paiement introuvable");
  return secret;
}

export function legacyFallbackWarning(keyring: Keyring): string | null {
  if (!keyring.usedLegacyFallback) return null;
  return "PAYMENT_LINK_SECRET absent : les liens de paiement sont signés avec BETTER_AUTH_SECRET (kid legacy). Générez un secret dédié (openssl rand -base64 48) et définissez PAYMENT_LINK_SECRET (voir UPGRADE.md).";
}

// Dérive le token avec le secret du kid du Payment et ne le renvoie que s'il correspond à l'empreinte
// stockée. Aucune écriture : l'empreinte d'un lien déjà envoyé n'est jamais modifiée (D-05).
export function redisplayToken(
  keyring: Keyring,
  payment: { id: string; tokenKid: string | null; paymentTokenHash: string | null },
): string | null {
  if (!payment.paymentTokenHash) return null;
  const secret = keyring.secrets.get(payment.tokenKid ?? LEGACY_KID);
  if (!secret) return null;
  const token = derivePaymentToken(secret, payment.id);
  const derived = Buffer.from(hashPaymentToken(token));
  const stored = Buffer.from(payment.paymentTokenHash);
  if (derived.length !== stored.length || !timingSafeEqual(derived, stored)) return null;
  return token;
}
