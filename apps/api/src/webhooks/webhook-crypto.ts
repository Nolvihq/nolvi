import { decryptAesGcm, encryptAesGcm } from "../shared/aes-gcm";

// webhook-crypto.ts — enveloppe fine autour du helper partagé AES-256-GCM (shared/aes-gcm.ts).
//
// Sécurité (T-5-01/T-5-02/T-5-03) :
//  - Clé dérivée LAZILY à chaque appel (process.env lu à l'exécution, jamais au module top-level).
//  - Format stocké "iv:authTag:ciphertext" (hex) inchangé : les secrets déjà chiffrés restent lisibles.
//  - Clé JAMAIS loggée (T-5-03) — dérivée en fonction locale uniquement.

function deriveKey(): Buffer {
  const hex = process.env.WEBHOOK_ENCRYPTION_KEY;
  if (!hex) {
    throw new Error("WEBHOOK_ENCRYPTION_KEY is not set — required for webhook secret encryption");
  }
  const key = Buffer.from(hex, "hex");
  if (key.length !== 32) {
    throw new Error(
      `WEBHOOK_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes), got ${key.length} bytes`,
    );
  }
  return key;
}

/** Chiffre un secret webhook (IV aléatoire par appel). Retourne "iv:authTag:ciphertext" (hex). */
export function encryptWebhookSecret(plain: string): string {
  return encryptAesGcm(plain, deriveKey());
}

/** Déchiffre un secret webhook stocké. Lève si le tag est altéré ou le format invalide. */
export function decryptWebhookSecret(stored: string): string {
  return decryptAesGcm(stored, deriveKey());
}
