import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptAesGcm, encryptAesGcm } from "./aes-gcm";

describe("aes-gcm", () => {
  const key = randomBytes(32);

  it("restitue le clair après chiffrement puis déchiffrement", () => {
    expect(decryptAesGcm(encryptAesGcm("secret", key), key)).toBe("secret");
  });

  it("produit des chiffrés différents pour un même clair (IV aléatoire)", () => {
    expect(encryptAesGcm("secret", key)).not.toBe(encryptAesGcm("secret", key));
  });

  it("sérialise en iv:tag:cipher hex avec un IV de 24 caractères", () => {
    const parts = encryptAesGcm("secret", key).split(":");
    expect(parts).toHaveLength(3);
    expect(parts[0]).toHaveLength(24);
    for (const part of parts) expect(part).toMatch(/^[0-9a-f]+$/);
  });

  it("refuse de déchiffrer avec une autre clé", () => {
    const stored = encryptAesGcm("secret", key);
    expect(() => decryptAesGcm(stored, randomBytes(32))).toThrow();
  });

  it("refuse un tag altéré", () => {
    const [iv, tag, ct] = encryptAesGcm("secret", key).split(":");
    const flipped = (tag[0] === "0" ? "1" : "0") + tag.slice(1);
    expect(() => decryptAesGcm(`${iv}:${flipped}:${ct}`, key)).toThrow();
  });

  it("refuse un format à segments invalides", () => {
    expect(() => decryptAesGcm("abc:def", key)).toThrow(/Invalid stored format/);
  });

  it("refuse une clé qui ne fait pas 32 octets", () => {
    const msg = "Clé AES-256 invalide (32 octets attendus).";
    expect(() => encryptAesGcm("x", randomBytes(16))).toThrow(msg);
    expect(() => decryptAesGcm("aa:bb:cc", randomBytes(16))).toThrow(msg);
  });
});
