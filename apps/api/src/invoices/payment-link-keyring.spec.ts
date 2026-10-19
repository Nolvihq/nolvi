import { describe, expect, it } from "vitest";
import { derivePaymentToken, hashPaymentToken } from "@kessel/payments";
import {
  LEGACY_KID,
  buildKeyring,
  currentSecret,
  legacyFallbackWarning,
  redisplayToken,
} from "./payment-link-keyring";

const L = "legacy-secret-0123456789-0123456789-abcd";
const A = "secret-a-0123456789-0123456789-abcdefgh";
const Z = "secret-z-0123456789-0123456789-abcdefgh";

describe("buildKeyring", () => {
  it("replie sur BETTER_AUTH_SECRET (kid legacy) sans PAYMENT_LINK_SECRET", () => {
    const k = buildKeyring({ BETTER_AUTH_SECRET: L });
    expect(k.currentKid).toBe(LEGACY_KID);
    expect(k.usedLegacyFallback).toBe(true);
    expect(k.secrets.get(LEGACY_KID)).toBe(L);
    expect(currentSecret(k)).toBe(L);
  });

  it("utilise PAYMENT_LINK_SECRET sous le kid v1 par défaut", () => {
    const k = buildKeyring({ BETTER_AUTH_SECRET: L, PAYMENT_LINK_SECRET: A });
    expect(k.currentKid).toBe("v1");
    expect(k.usedLegacyFallback).toBe(false);
    expect(k.secrets.get("legacy")).toBe(L);
    expect(k.secrets.get("v1")).toBe(A);
  });

  it("charge les anciens secrets de PAYMENT_LINK_SECRET_PREVIOUS", () => {
    const k = buildKeyring({
      BETTER_AUTH_SECRET: L,
      PAYMENT_LINK_SECRET: Z,
      PAYMENT_LINK_KID: "v2",
      PAYMENT_LINK_SECRET_PREVIOUS: `v1:${A},v0:${Z}`,
    });
    expect([...k.secrets.keys()].sort()).toEqual(["legacy", "v0", "v1", "v2"]);
    expect(k.currentKid).toBe("v2");
  });

  it("conserve les ':' dans un secret", () => {
    const k = buildKeyring({
      BETTER_AUTH_SECRET: L,
      PAYMENT_LINK_SECRET: Z,
      PAYMENT_LINK_SECRET_PREVIOUS: "v0:a:b",
    });
    expect(k.secrets.get("v0")).toBe("a:b");
  });

  it("ignore les entrées mal formées et ne remplace jamais legacy", () => {
    const k = buildKeyring({
      BETTER_AUTH_SECRET: L,
      PAYMENT_LINK_SECRET: A,
      PAYMENT_LINK_SECRET_PREVIOUS: `nokid,:x,legacy:${Z}`,
    });
    expect([...k.secrets.keys()].sort()).toEqual(["legacy", "v1"]);
    expect(k.secrets.get("legacy")).toBe(L);
  });

  it("échoue sans BETTER_AUTH_SECRET", () => {
    expect(() => buildKeyring({})).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("traite les valeurs vides ou blanches comme absentes", () => {
    for (const blank of ["", "   "]) {
      const k = buildKeyring({
        BETTER_AUTH_SECRET: L,
        PAYMENT_LINK_SECRET: blank,
        PAYMENT_LINK_KID: "",
        PAYMENT_LINK_SECRET_PREVIOUS: "",
      });
      expect(k.currentKid).toBe("legacy");
      expect(k.usedLegacyFallback).toBe(true);
    }
  });
});

describe("legacyFallbackWarning", () => {
  it("renvoie le message exact en repli, null sinon", () => {
    expect(legacyFallbackWarning(buildKeyring({ BETTER_AUTH_SECRET: L }))).toBe(
      "PAYMENT_LINK_SECRET absent : les liens de paiement sont signés avec BETTER_AUTH_SECRET (kid legacy). Générez un secret dédié (openssl rand -base64 48) et définissez PAYMENT_LINK_SECRET (voir UPGRADE.md).",
    );
    expect(legacyFallbackWarning(buildKeyring({ BETTER_AUTH_SECRET: L, PAYMENT_LINK_SECRET: A }))).toBeNull();
  });
});

describe("redisplayToken", () => {
  const id = "pay-1";
  const keyring = buildKeyring({ BETTER_AUTH_SECRET: L, PAYMENT_LINK_SECRET: A });

  it("dérive le token avec le secret du kid", () => {
    const token = derivePaymentToken(A, id);
    expect(redisplayToken(keyring, { id, tokenKid: "v1", paymentTokenHash: hashPaymentToken(token) })).toBe(token);
  });

  it("renvoie null si l'empreinte diffère", () => {
    expect(redisplayToken(keyring, { id, tokenKid: "v1", paymentTokenHash: hashPaymentToken("autre") })).toBeNull();
  });

  it("renvoie null pour un kid inconnu ou une empreinte absente", () => {
    const hash = hashPaymentToken(derivePaymentToken(A, id));
    expect(redisplayToken(keyring, { id, tokenKid: "v9", paymentTokenHash: hash })).toBeNull();
    expect(redisplayToken(keyring, { id, tokenKid: "v1", paymentTokenHash: null })).toBeNull();
  });

  it("résout tokenKid null via legacy", () => {
    const token = derivePaymentToken(L, id);
    expect(redisplayToken(keyring, { id, tokenKid: null, paymentTokenHash: hashPaymentToken(token) })).toBe(token);
  });
});
