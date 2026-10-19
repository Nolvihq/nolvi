import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";

// aes-gcm.ts — AES-256-GCM réversible, clé fournie par l'appelant.
//
//  - IV de 12 octets (96 bits) aléatoires par chiffrement, jamais fixe.
//  - Format stocké "iv:authTag:ciphertext" (tout en hex), identique à l'existant webhook.
//  - authTag GCM (16 octets) vérifié à chaque déchiffrement : intégrité garantie.
//  - Reste dans apps/api : ne PAS déplacer dans @kessel/shared (importé par le navigateur via Vite).

const ALGO = "aes-256-gcm" as const;
const IV_BYTES = 12;
const KEY_BYTES = 32;

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new Error("Clé AES-256 invalide (32 octets attendus).");
  }
}

/** Chiffre `plain` ; retourne "iv:authTag:ciphertext" (hex), prêt à persister. */
export function encryptAesGcm(plain: string, key: Buffer): string {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

/** Déchiffre un "iv:authTag:ciphertext" (hex). Lève si tag altéré, mauvaise clé ou format invalide. */
export function decryptAesGcm(stored: string, key: Buffer): string {
  assertKey(key);
  const parts = stored.split(":");
  if (parts.length !== 3) {
    throw new Error(`Invalid stored format: expected "iv:authTag:ciphertext", got ${parts.length} segments`);
  }
  const [ivHex, tagHex, ctHex] = parts;
  const decipher = createDecipheriv(ALGO, key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(ctHex, "hex")), decipher.final()]).toString("utf8");
}
