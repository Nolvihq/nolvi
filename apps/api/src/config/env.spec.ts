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

  it("accepte les variables PAYMENT_LINK_* vides et applique le kid par défaut", () => {
    const result = envValidationSchema.validate({
      ...validInput,
      PAYMENT_LINK_SECRET: "",
      PAYMENT_LINK_SECRET_PREVIOUS: "",
      PAYMENT_LINK_KID: "",
    });
    expect(result.error).toBeUndefined();
    expect(result.value.PAYMENT_LINK_KID).toBe("v1");
  });

  it("refuse un PAYMENT_LINK_SECRET trop court", () => {
    const result = envValidationSchema.validate({ ...validInput, PAYMENT_LINK_SECRET: "court" });
    expect(result.error?.message).toMatch(/PAYMENT_LINK_SECRET/);
  });

  it("refuse le kid réservé legacy", () => {
    const result = envValidationSchema.validate({ ...validInput, PAYMENT_LINK_KID: "legacy" });
    expect(result.error?.message).toMatch(/PAYMENT_LINK_KID/);
  });

  it("accepte un PAYMENT_LINK_SECRET_PREVIOUS bien formé", () => {
    const result = envValidationSchema.validate({
      ...validInput,
      PAYMENT_LINK_SECRET_PREVIOUS: `v0:${"b".repeat(32)}`,
    });
    expect(result.error).toBeUndefined();
  });

  it("accepte les variables SMTP vides et applique les défauts (port 587, secure false)", () => {
    const result = envValidationSchema.validate({
      ...validInput,
      SMTP_HOST: "",
      SMTP_PORT: "",
      SMTP_USER: "",
      SMTP_PASSWORD: "",
      MAIL_FROM: "",
      SMTP_SECURE: "",
    });
    expect(result.error).toBeUndefined();
    expect(result.value.SMTP_PORT).toBe(587);
    expect(result.value.SMTP_SECURE).toBe(false);
  });

  it("exige MAIL_FROM quand SMTP_HOST est défini", () => {
    const sansFrom = envValidationSchema.validate({ ...validInput, SMTP_HOST: "smtp.test" });
    expect(sansFrom.error?.message).toContain("MAIL_FROM est requis quand SMTP_HOST est défini");
    const videFrom = envValidationSchema.validate({ ...validInput, SMTP_HOST: "smtp.test", MAIL_FROM: "" });
    expect(videFrom.error?.message).toContain("MAIL_FROM est requis quand SMTP_HOST est défini");
  });

  it("valide MAIL_FROM comme email dès qu'il est non vide", () => {
    const invalide = envValidationSchema.validate({ ...validInput, SMTP_HOST: "smtp.test", MAIL_FROM: "pas-un-email" });
    expect(invalide.error).toBeDefined();
    const valide = envValidationSchema.validate({ ...validInput, SMTP_HOST: "smtp.test", MAIL_FROM: "noreply@agence.fr" });
    expect(valide.error).toBeUndefined();
    const sansHote = envValidationSchema.validate({ ...validInput, MAIL_FROM: "pas-un-email" });
    expect(sansHote.error).toBeDefined();
  });

  it("ne retourne pas d'erreur si tous les requis sont présents et les optionnels absents", () => {
    // STRIPE_WEBHOOK_SECRET optionnel : ne crash pas.
    const result = envValidationSchema.validate(validInput);
    expect(result.error).toBeUndefined();
  });

  describe("redirections OAuth supplémentaires des connecteurs (MCP-04)", () => {
    const redirectsError = (value: string) => envValidationSchema.validate({ ...validInput, MCP_OAUTH_REDIRECT_URIS: value }).error?.message;

    it("accepte l'absence de la variable, une valeur vide et une liste d'URI séparées par des virgules", () => {
      expect(envValidationSchema.validate(validInput).error).toBeUndefined();
      expect(redirectsError("")).toBeUndefined();
      expect(redirectsError("https://a.example.test/cb")).toBeUndefined();
      expect(redirectsError("https://a.example.test/cb, http://127.0.0.1:9000/cb")).toBeUndefined();
    });

    it("refuse un élément qui n'est pas une URI, en nommant la variable", () => {
      expect(redirectsError("https://a.example.test/cb,pas une uri")).toMatch(/MCP_OAUTH_REDIRECT_URIS/);
    });
  });

  describe("fournisseur d'IA déclaré (D-12, D-13)", () => {
    const aiError = (ai: Record<string, string | undefined>) => envValidationSchema.validate({ ...validInput, ...ai }).error?.message;

    it("démarre sans AI_PROVIDER, sans défaut de fournisseur ni de modèle", () => {
      const result = envValidationSchema.validate({
        ...validInput,
        AI_PROVIDER: "",
        KESSEL_AI_MODEL: "",
        AI_BASE_URL: "",
        AI_API_KEY: "",
        AI_AWS_REGION: "",
        PROCESSOR_AI_REGION: "",
      });
      expect(result.error).toBeUndefined();
      expect(result.value.AI_PROVIDER).toBeUndefined();
      expect(result.value.KESSEL_AI_MODEL).toBeUndefined();
    });

    it("05 IN-01 : AI_PROVIDER fait d'espaces démarre comme vide, IA désactivée", () => {
      const result = envValidationSchema.validate({ ...validInput, AI_PROVIDER: "   " });
      expect(result.error).toBeUndefined();
      expect(result.value.AI_PROVIDER).toBeUndefined();
    });

    it("05 IN-01 : AI_PROVIDER entouré d'espaces vaut sa valeur nettoyée ; une valeur inconnue reste refusée", () => {
      const result = envValidationSchema.validate({
        ...validInput,
        AI_PROVIDER: " anthropic ",
        KESSEL_AI_MODEL: "m",
        ANTHROPIC_API_KEY: "sk-ant-api03-test",
      });
      expect(result.error).toBeUndefined();
      expect(result.value.AI_PROVIDER).toBe("anthropic");
      expect(aiError({ AI_PROVIDER: " foo " })).toContain("AI_PROVIDER doit valoir anthropic, bedrock ou openai-compatible");
    });

    it("démarre avec la seule clé Anthropic : l'IA reste désactivée", () => {
      const result = envValidationSchema.validate({ ...validInput, ANTHROPIC_API_KEY: "sk-ant-api03-test" });
      expect(result.error).toBeUndefined();
    });

    it("accepte chaque fournisseur complet", () => {
      const complets: Record<string, string>[] = [
        { AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "m", ANTHROPIC_API_KEY: "sk-ant-api03-test" },
        { AI_PROVIDER: "bedrock", KESSEL_AI_MODEL: "m", AI_AWS_REGION: "eu-west-3" },
        { AI_PROVIDER: "openai-compatible", KESSEL_AI_MODEL: "m", AI_BASE_URL: "http://localhost:11434/v1" },
      ];
      for (const ai of complets) expect(aiError(ai)).toBeUndefined();
    });

    it("refuse anthropic sans modèle ni clé réelle", () => {
      const message = "Configuration IA incomplète : AI_PROVIDER=anthropic exige KESSEL_AI_MODEL, ANTHROPIC_API_KEY. Renseignez-les, ou videz AI_PROVIDER pour désactiver l'IA.";
      expect(aiError({ AI_PROVIDER: "anthropic" })).toContain(message);
      expect(aiError({ AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "m", ANTHROPIC_API_KEY: "changeme-anthropic-api-key" })).toContain(
        "AI_PROVIDER=anthropic exige ANTHROPIC_API_KEY.",
      );
    });

    it("refuse openai-compatible sans AI_BASE_URL", () => {
      expect(aiError({ AI_PROVIDER: "openai-compatible", KESSEL_AI_MODEL: "m" })).toContain(
        "Configuration IA incomplète : AI_PROVIDER=openai-compatible exige AI_BASE_URL",
      );
    });

    it("refuse bedrock sans région ni modèle", () => {
      expect(aiError({ AI_PROVIDER: "bedrock" })).toContain("AI_PROVIDER=bedrock exige KESSEL_AI_MODEL, AI_AWS_REGION");
    });

    it("refuse une valeur inconnue d'AI_PROVIDER", () => {
      expect(aiError({ AI_PROVIDER: "gpt" })).toContain(
        "AI_PROVIDER doit valoir anthropic, bedrock ou openai-compatible (reçu : gpt).",
      );
    });

    it("refuse un AI_BASE_URL qui n'est pas une URI", () => {
      expect(aiError({ AI_PROVIDER: "openai-compatible", KESSEL_AI_MODEL: "m", AI_BASE_URL: "pas une uri" })).toMatch(/AI_BASE_URL/);
    });

    it("ne cite jamais la valeur d'une clé dans un message", () => {
      const message = aiError({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "changeme-secret-visible" }) ?? "";
      expect(message).not.toContain("changeme-secret-visible");
    });
  });

  describe("EINVOICE_CREDENTIALS_KEYS (v1.3 phase 6)", () => {
    const base = {
      DATABASE_URL: "postgresql://localhost/test",
      BETTER_AUTH_SECRET: "a".repeat(32),
      STRIPE_SECRET_KEY: "sk_test_valid_key",
      PORTAL_JWT_SECRET: "a".repeat(32),
      WEBHOOK_ENCRYPTION_KEY: "a".repeat(64),
    };

    it("accepte une valeur vide ou absente (instance mise à jour sans la clé)", () => {
      expect(envValidationSchema.validate({ ...base, EINVOICE_CREDENTIALS_KEYS: "" }).error).toBeUndefined();
      expect(envValidationSchema.validate(base).error).toBeUndefined();
    });

    it("accepte une valeur bien formée, avec une ou plusieurs clés", () => {
      const one = `k1:${"ab".repeat(32)}`;
      expect(envValidationSchema.validate({ ...base, EINVOICE_CREDENTIALS_KEYS: one }).error).toBeUndefined();
      expect(
        envValidationSchema.validate({ ...base, EINVOICE_CREDENTIALS_KEYS: `k2:${"cd".repeat(32)},${one}` }).error,
      ).toBeUndefined();
    });

    it("refuse une valeur mal formée avec un message qui cite la variable mais pas la valeur", () => {
      const result = envValidationSchema.validate({ ...base, EINVOICE_CREDENTIALS_KEYS: "k1:zz" });
      expect(result.error?.message).toMatch(/EINVOICE_CREDENTIALS_KEYS/);
      expect(result.error?.message).not.toContain("k1:zz");
    });
  });
});
