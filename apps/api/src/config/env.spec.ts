import { describe, expect, it } from "vitest";
import { envValidationSchema } from "./env.validation";

// Wave 0 — RED stub. env.validation.ts n'existe pas encore → DOIT échouer.
// L'implémentation est livrée en Wave 1, plan 04.
// Valide : STRIPE_SECRET_KEY requis au boot, STRIPE_WEBHOOK_SECRET optionnel.

describe("envValidationSchema — validation des secrets au boot", () => {
  // Fixture de base valide : tous les requis présents, optionnels absents.
  // BETTER_AUTH_SECRET (>=32) est devenu requis (HIGH#MEDIUM code-review 2026-06-26) —
  // sans lui, les sessions Better Auth ne sont pas signées de façon sûre.
  const validInput = {
    DATABASE_URL: "postgresql://localhost/test",
    BETTER_AUTH_SECRET: "a".repeat(32),
    STRIPE_SECRET_KEY: "sk_test_valid_key",
    PORTAL_JWT_SECRET: "a".repeat(32),
    WEBHOOK_ENCRYPTION_KEY: "a".repeat(64),
  };

  it("retourne une erreur si STRIPE_SECRET_KEY est absent", () => {
    // Arrange — tout valide sauf STRIPE_SECRET_KEY.
    const { STRIPE_SECRET_KEY: _omit, ...input } = validInput;
    // Act
    const result = envValidationSchema.validate(input);
    // Assert
    expect(result.error).toBeDefined();
  });

  it("mentionne STRIPE_SECRET_KEY dans le message d'erreur", () => {
    const { STRIPE_SECRET_KEY: _omit, ...input } = validInput;
    const result = envValidationSchema.validate(input);
    expect(result.error?.message).toMatch(/STRIPE_SECRET_KEY/);
  });

  it("retourne une erreur si BETTER_AUTH_SECRET est absent", () => {
    const { BETTER_AUTH_SECRET: _omit, ...input } = validInput;
    const result = envValidationSchema.validate(input);
    expect(result.error?.message).toMatch(/BETTER_AUTH_SECRET/);
  });

  it("retourne une erreur si BETTER_AUTH_SECRET fait moins de 32 caractères", () => {
    const result = envValidationSchema.validate({ ...validInput, BETTER_AUTH_SECRET: "tooshort" });
    expect(result.error?.message).toMatch(/BETTER_AUTH_SECRET/);
  });

  it("ne retourne pas d'erreur si tous les requis sont présents et les optionnels absents", () => {
    // STRIPE_WEBHOOK_SECRET optionnel : ne crash pas.
    const result = envValidationSchema.validate(validInput);
    expect(result.error).toBeUndefined();
  });
});
