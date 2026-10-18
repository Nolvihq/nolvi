import { describe, expect, it } from "vitest";
import { derivePaymentToken } from "./stripe.tokens";

describe("derivePaymentToken (Phase 6, D-20)", () => {
  it("est stable pour le même secret et le même paiement", () => {
    expect(derivePaymentToken("s", "id-1")).toBe(derivePaymentToken("s", "id-1"));
  });

  it("diffère selon le paiement et selon le secret", () => {
    const base = derivePaymentToken("s", "id-1");
    expect(derivePaymentToken("s", "id-2")).not.toBe(base);
    expect(derivePaymentToken("s2", "id-1")).not.toBe(base);
  });

  it("produit du base64url de 32 octets sans padding", () => {
    expect(derivePaymentToken("s", "id-1")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("refuse un secret vide", () => {
    expect(() => derivePaymentToken("", "id")).toThrow();
  });
});
