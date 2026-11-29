import { Logger } from "@nestjs/common";
import type { PaCredentials } from "@kessel/einvoicing";
import { decryptAesGcm, encryptAesGcm } from "../shared/aes-gcm";

// einvoice-credentials.ts : chiffrement des identifiants de plateforme agréée par un trousseau à identifiant de clé.
//
// Pourquoi un identifiant de clé (kid) en colonne séparée : le format de aes-gcm.ts ("iv:authTag:ciphertext") n'en
// porte pas. EInvoiceConnection.credentialsKeyId garde donc le kid de la clé qui a chiffré la ligne, à côté du chiffré.
//
// Trousseau EINVOICE_CREDENTIALS_KEYS : `kid:<64 hex>,kid:<64 hex>`. La première entrée est la clé courante (elle
// chiffre) ; les suivantes ne servent qu'à déchiffrer. Rotation : ajouter la nouvelle clé EN TÊTE et garder l'ancienne
// tant que des connexions l'utilisent.
//
// Sécurité : la variable est lue à chaque appel (jamais au chargement du module), comme webhook-crypto.ts ; aucune
// erreur ni aucun journal ne contient l'hexadécimal d'une clé, un identifiant client, un secret ou un chiffré.

const KID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const KEY_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;

export interface EInvoiceKeyring {
  currentKid: string;
  keys: ReadonlyMap<string, Buffer>;
}

// Vide ou blanc = non configuré (`${VAR:-}` de compose, `VAR=` de .env.example). Entrée invalide : erreur sans la clé.
export function parseEInvoiceKeyring(raw: string | undefined): EInvoiceKeyring | null {
  const value = raw?.trim();
  if (!value) return null;

  const keys = new Map<string, Buffer>();
  let currentKid: string | undefined;
  for (const [index, part] of value.split(",").entries()) {
    const position = index + 1;
    const separator = part.indexOf(":");
    const kid = separator < 0 ? "" : part.slice(0, separator).trim();
    const hex = separator < 0 ? "" : part.slice(separator + 1).trim();
    if (!KID_PATTERN.test(kid) || !KEY_HEX_PATTERN.test(hex)) {
      throw new Error(
        `EINVOICE_CREDENTIALS_KEYS invalide à l'entrée ${position} : format attendu kid:<64 caractères hexadécimaux>.`,
      );
    }
    if (keys.has(kid)) {
      throw new Error(`EINVOICE_CREDENTIALS_KEYS invalide : identifiant de clé dupliqué à l'entrée ${position}.`);
    }
    keys.set(kid, Buffer.from(hex, "hex"));
    currentKid ??= kid;
  }
  if (currentKid === undefined) throw new Error("EINVOICE_CREDENTIALS_KEYS invalide : aucune clé.");
  return { currentKid, keys };
}

function readKeyring(): EInvoiceKeyring | null {
  return parseEInvoiceKeyring(process.env.EINVOICE_CREDENTIALS_KEYS);
}

let malformedKeyringWarned = false;

function warnMalformedKeyringOnce(error: unknown): void {
  if (malformedKeyringWarned) return;
  malformedKeyringWarned = true;
  const reason = error instanceof Error ? error.message : "erreur d'analyse inconnue";
  new Logger("EInvoiceCredentials").warn(
    `EINVOICE_CREDENTIALS_KEYS mal formée, la connexion répond « non configurée » : ${reason}`,
  );
}

// Vrai si un trousseau valide est configuré. Un trousseau mal formé compte comme non configuré : la connexion
// répond alors 503 NOT_CONFIGURED au lieu de lever une erreur interne. L'opérateur ne voit sinon aucune raison à ce
// « non configuré » : un avertissement est donc journalisé une fois par processus (06 IN-04), avec le seul message de
// l'erreur d'analyse (position de l'entrée), jamais la valeur de la variable.
export function isEInvoiceKeyringConfigured(): boolean {
  try {
    return readKeyring() !== null;
  } catch (error: unknown) {
    warnMalformedKeyringOnce(error);
    return false;
  }
}

export function encryptEInvoiceCredentials(creds: PaCredentials): { cipher: string; keyId: string } {
  const keyring = readKeyring();
  if (!keyring) throw new Error("EINVOICE_CREDENTIALS_KEYS n'est pas configurée.");
  const key = keyring.keys.get(keyring.currentKid) as Buffer;
  const plain = JSON.stringify({ clientId: creds.clientId, clientSecret: creds.clientSecret });
  return { cipher: encryptAesGcm(plain, key), keyId: keyring.currentKid };
}

export function decryptEInvoiceCredentials(cipher: string, keyId: string): PaCredentials {
  const keyring = readKeyring();
  if (!keyring) throw new Error("EINVOICE_CREDENTIALS_KEYS n'est pas configurée.");
  const key = keyring.keys.get(keyId);
  if (!key) throw new Error("Clé de chiffrement des identifiants introuvable dans le trousseau pour cet identifiant de clé.");
  const parsed: unknown = JSON.parse(decryptAesGcm(cipher, key));
  const record = parsed as { clientId?: unknown; clientSecret?: unknown };
  if (typeof record?.clientId !== "string" || typeof record.clientSecret !== "string") {
    throw new Error("Identifiants chiffrés illisibles.");
  }
  return { clientId: record.clientId, clientSecret: record.clientSecret };
}
