import { afterEach, describe, expect, it } from "vitest";
import {
  decryptEInvoiceCredentials,
  encryptEInvoiceCredentials,
  isEInvoiceKeyringConfigured,
  parseEInvoiceKeyring,
} from "./einvoice-credentials";

// Trousseau de chiffrement des identifiants de plateforme agréée : unitaire, sans base.

const HEX_A = "a1".repeat(32);
const HEX_B = "b2".repeat(32);
const CREDS = { clientId: "client-sentinelle", clientSecret: "secret-sentinelle" };

describe("trousseau des identifiants de plateforme agréée", () => {
  const initial = process.env.EINVOICE_CREDENTIALS_KEYS;
  afterEach(() => {
    if (initial === undefined) delete process.env.EINVOICE_CREDENTIALS_KEYS;
    else process.env.EINVOICE_CREDENTIALS_KEYS = initial;
  });

  it("renvoie null pour une valeur absente, vide ou blanche", () => {
    expect(parseEInvoiceKeyring(undefined)).toBeNull();
    expect(parseEInvoiceKeyring("")).toBeNull();
    expect(parseEInvoiceKeyring("   ")).toBeNull();
  });

  it("garde la première entrée comme clé courante", () => {
    const keyring = parseEInvoiceKeyring(`k2:${HEX_B},k1:${HEX_A}`);
    expect(keyring?.currentKid).toBe("k2");
    expect([...(keyring?.keys.keys() ?? [])]).toEqual(["k2", "k1"]);
  });

  it("chiffre puis déchiffre avec la clé courante", () => {
    process.env.EINVOICE_CREDENTIALS_KEYS = `k1:${HEX_A}`;
    const { cipher, keyId } = encryptEInvoiceCredentials(CREDS);
    expect(keyId).toBe("k1");
    expect(cipher).not.toContain(CREDS.clientSecret);
    expect(decryptEInvoiceCredentials(cipher, keyId)).toEqual(CREDS);
  });

  it("déchiffre après rotation un chiffré produit sous l'ancienne clé et chiffre les nouveaux sous la nouvelle", () => {
    process.env.EINVOICE_CREDENTIALS_KEYS = `k1:${HEX_A}`;
    const old = encryptEInvoiceCredentials(CREDS);

    process.env.EINVOICE_CREDENTIALS_KEYS = `k2:${HEX_B},k1:${HEX_A}`;
    expect(decryptEInvoiceCredentials(old.cipher, old.keyId)).toEqual(CREDS);
    expect(encryptEInvoiceCredentials(CREDS).keyId).toBe("k2");
  });

  it("lève sans citer la clé quand l'identifiant de clé est inconnu", () => {
    process.env.EINVOICE_CREDENTIALS_KEYS = `k1:${HEX_A}`;
    const { cipher } = encryptEInvoiceCredentials(CREDS);
    let message = "";
    try {
      decryptEInvoiceCredentials(cipher, "k9");
    } catch (error: unknown) {
      message = (error as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toContain(HEX_A);
  });

  it("refuse un chiffré lu avec une autre clé que celle qui l'a produit", () => {
    process.env.EINVOICE_CREDENTIALS_KEYS = `k1:${HEX_A}`;
    const { cipher } = encryptEInvoiceCredentials(CREDS);
    process.env.EINVOICE_CREDENTIALS_KEYS = `k1:${HEX_B}`;
    expect(() => decryptEInvoiceCredentials(cipher, "k1")).toThrow();
  });

  it("lève pour une clé de 63 caractères, sans afficher la clé", () => {
    const short = HEX_A.slice(0, 63);
    let message = "";
    try {
      parseEInvoiceKeyring(`k1:${short}`);
    } catch (error: unknown) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/EINVOICE_CREDENTIALS_KEYS/);
    expect(message).not.toContain(short);
  });

  it("lève pour un identifiant de clé dupliqué, sans afficher la clé", () => {
    let message = "";
    try {
      parseEInvoiceKeyring(`k1:${HEX_A},k1:${HEX_B}`);
    } catch (error: unknown) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/dupliqué/);
    expect(message).not.toContain(HEX_A);
    expect(message).not.toContain(HEX_B);
  });

  it("lève pour une entrée sans séparateur ou sans identifiant", () => {
    expect(() => parseEInvoiceKeyring(HEX_A)).toThrow();
    expect(() => parseEInvoiceKeyring(`:${HEX_A}`)).toThrow();
  });

  it("isEInvoiceKeyringConfigured : vrai si bien formé, faux si vide ou mal formé", () => {
    process.env.EINVOICE_CREDENTIALS_KEYS = `k1:${HEX_A}`;
    expect(isEInvoiceKeyringConfigured()).toBe(true);
    process.env.EINVOICE_CREDENTIALS_KEYS = "";
    expect(isEInvoiceKeyringConfigured()).toBe(false);
    process.env.EINVOICE_CREDENTIALS_KEYS = "k1:zz";
    expect(isEInvoiceKeyringConfigured()).toBe(false);
  });

  it("chiffrer sans trousseau lève", () => {
    delete process.env.EINVOICE_CREDENTIALS_KEYS;
    expect(() => encryptEInvoiceCredentials(CREDS)).toThrow();
  });
});
