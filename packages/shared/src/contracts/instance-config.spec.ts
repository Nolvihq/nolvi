import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPORT_TTL_DAYS,
  DEFAULT_LEGAL_VERSION,
  OPEN_MODE_DEFAULT_QUOTAS,
  formatInstallCode,
  isConfiguredValue,
  missingAiProviderVars,
  normalizeInstallCode,
  parisMonthRange,
  previousParisMonth,
  quotaPeriod,
  quotaResetAt,
  resolveAiProviderSettings,
  resolveInstanceConfig,
} from "./instance-config";

describe("quotaPeriod : mois civil de Paris", () => {
  it("bascule au mois suivant à minuit Paris (fin octobre, heure d'hiver)", () => {
    expect(quotaPeriod(new Date("2026-10-31T23:30:00Z"))).toBe("2026-11");
    expect(quotaPeriod(new Date("2026-10-31T22:59:59Z"))).toBe("2026-10");
  });

  it("reste sur le mois courant juste avant minuit Paris en heure d'été", () => {
    expect(quotaPeriod(new Date("2026-03-31T21:59:59Z"))).toBe("2026-03");
    expect(quotaPeriod(new Date("2026-03-31T22:00:00Z"))).toBe("2026-04");
  });
});

describe("quotaResetAt : 1er du mois suivant, 00:00 Paris", () => {
  it("renvoie l'instant UTC correspondant en heure d'hiver", () => {
    expect(quotaResetAt("2026-11")).toBe("2026-11-30T23:00:00.000Z");
    expect(quotaResetAt("2026-12")).toBe("2026-12-31T23:00:00.000Z");
  });

  it("renvoie l'instant UTC correspondant en heure d'été", () => {
    expect(quotaResetAt("2026-06")).toBe("2026-06-30T22:00:00.000Z");
  });
});

describe("previousParisMonth", () => {
  it("renvoie le mois précédent à l'heure de Paris", () => {
    expect(previousParisMonth(new Date("2026-12-01T00:30:00+01:00"))).toBe("2026-11");
  });

  it("franchit le changement d'année", () => {
    expect(previousParisMonth(new Date("2026-01-01T05:00:00+01:00"))).toBe("2025-12");
  });

  it("utilise le mois de Paris, pas celui d'UTC", () => {
    expect(previousParisMonth(new Date("2026-11-30T23:30:00Z"))).toBe("2026-11");
  });
});

describe("parisMonthRange", () => {
  it("renvoie des bornes UTC, la fin étant exclusive", () => {
    expect(parisMonthRange("2026-11")).toEqual({
      start: new Date("2026-10-31T23:00:00.000Z"),
      end: new Date("2026-11-30T23:00:00.000Z"),
    });
  });

  it("couvre un mois qui contient le passage à l'heure d'été", () => {
    expect(parisMonthRange("2026-03")).toEqual({
      start: new Date("2026-02-28T23:00:00.000Z"),
      end: new Date("2026-03-31T22:00:00.000Z"),
    });
  });

  it("franchit le changement d'année", () => {
    expect(parisMonthRange("2026-12").end).toEqual(new Date("2026-12-31T23:00:00.000Z"));
    expect(parisMonthRange("2026-12").start).toEqual(new Date("2026-11-30T23:00:00.000Z"));
  });
});

describe("isConfiguredValue", () => {
  it.each(["", "   ", "changeme-anthropic-api-key", "CHANGEME", "change-me-later", "sk_test_xxx", "whsec_xxx", "xxx"])(
    "refuse %j",
    (value) => {
      expect(isConfiguredValue(value)).toBe(false);
    },
  );

  it("refuse null et undefined", () => {
    expect(isConfiguredValue(null)).toBe(false);
    expect(isConfiguredValue(undefined)).toBe(false);
  });

  it("accepte une vraie valeur", () => {
    expect(isConfiguredValue("sk_live_51Hreal")).toBe(true);
    expect(isConfiguredValue("xxxy")).toBe(true);
  });
});

describe("resolveInstanceConfig", () => {
  it("applique les défauts d'une instance fermée sans configuration", () => {
    const config = resolveInstanceConfig({});
    expect(config.signupMode).toBe("closed");
    expect(config.quotas).toEqual({ ai: null, pdf: null });
    expect(config.captchaEnabled).toBe(false);
    expect(config.legalVersions).toEqual({ terms: DEFAULT_LEGAL_VERSION, privacy: DEFAULT_LEGAL_VERSION });
    expect(config.legalFiles).toEqual({ terms: null, privacy: null });
    expect(config.exportTtlDays).toBe(DEFAULT_EXPORT_TTL_DAYS);
    expect(config.exportTtlDays).toBe(7);
    expect(config.smtpConfigured).toBe(false);
    expect(config.stripeConfigured).toBe(false);
    expect(config.aiConfigured).toBe(false);
    expect(config.ai).toEqual({ kind: null, provider: null, model: null, region: null, modelStatus: null });
    expect(config.publicUrlIsLocal).toBe(false);
  });

  it("applique 20 générations IA et 50 PDF par mois en mode ouvert quand l'env est vide", () => {
    expect(resolveInstanceConfig({ SIGNUP_MODE: "open" }).quotas).toEqual({
      ai: OPEN_MODE_DEFAULT_QUOTAS.ai,
      pdf: OPEN_MODE_DEFAULT_QUOTAS.pdf,
    });
    expect(resolveInstanceConfig({ SIGNUP_MODE: "open" }).quotas).toEqual({ ai: 20, pdf: 50 });
  });

  it("garde zéro comme quota explicite", () => {
    expect(resolveInstanceConfig({ SIGNUP_MODE: "open", QUOTA_AI_PER_MONTH: "0" }).quotas.ai).toBe(0);
  });

  it("traite une valeur vide en mode fermé comme illimitée", () => {
    expect(resolveInstanceConfig({ QUOTA_PDF_PER_MONTH: "" }).quotas.pdf).toBeNull();
  });

  it("retombe sur la valeur du mode quand l'entier est invalide", () => {
    expect(resolveInstanceConfig({ SIGNUP_MODE: "open", QUOTA_AI_PER_MONTH: "beaucoup" }).quotas.ai).toBe(20);
    expect(resolveInstanceConfig({ QUOTA_AI_PER_MONTH: "-3" }).quotas.ai).toBeNull();
    expect(resolveInstanceConfig({ QUOTA_AI_PER_MONTH: "1.5" }).quotas.ai).toBeNull();
  });

  it("lit un quota explicite en mode fermé", () => {
    expect(resolveInstanceConfig({ QUOTA_AI_PER_MONTH: "5" }).quotas.ai).toBe(5);
  });

  it("borne la durée de rétention des exports entre 1 et 30 jours", () => {
    expect(resolveInstanceConfig({ EXPORT_TTL_DAYS: "14" }).exportTtlDays).toBe(14);
    expect(resolveInstanceConfig({ EXPORT_TTL_DAYS: "0" }).exportTtlDays).toBe(7);
    expect(resolveInstanceConfig({ EXPORT_TTL_DAYS: "31" }).exportTtlDays).toBe(7);
    expect(resolveInstanceConfig({ EXPORT_TTL_DAYS: "" }).exportTtlDays).toBe(7);
  });

  it("détecte une URL publique locale", () => {
    expect(resolveInstanceConfig({ BETTER_AUTH_URL: "http://localhost" }).publicUrlIsLocal).toBe(true);
    expect(resolveInstanceConfig({ BETTER_AUTH_URL: "http://127.0.0.1:3000" }).publicUrlIsLocal).toBe(true);
    expect(resolveInstanceConfig({ BETTER_AUTH_URL: "http://[::1]:3000" }).publicUrlIsLocal).toBe(true);
    expect(resolveInstanceConfig({ BETTER_AUTH_URL: "https://kessel.example.fr" }).publicUrlIsLocal).toBe(false);
    expect(resolveInstanceConfig({ BETTER_AUTH_URL: "pas une url" }).publicUrlIsLocal).toBe(false);
  });

  it("ne déclare configurés ni les placeholders ni les valeurs vides", () => {
    const placeholders = resolveInstanceConfig({
      SMTP_HOST: "  ",
      STRIPE_SECRET_KEY: "sk_test_xxx",
      STRIPE_WEBHOOK_SECRET: "whsec_xxx",
      AI_PROVIDER: "anthropic",
      KESSEL_AI_MODEL: "m-1",
      ANTHROPIC_API_KEY: "changeme-anthropic-api-key",
    });
    expect(placeholders.smtpConfigured).toBe(false);
    expect(placeholders.stripeConfigured).toBe(false);
    expect(placeholders.aiConfigured).toBe(false);
  });

  it("déclare configurés les vraies valeurs, Stripe exigeant la clé et le secret de webhook", () => {
    const real = resolveInstanceConfig({
      SMTP_HOST: "smtp.example.fr",
      STRIPE_SECRET_KEY: "sk_live_51Hreal",
      STRIPE_WEBHOOK_SECRET: "whsec_real",
      AI_PROVIDER: "anthropic",
      KESSEL_AI_MODEL: "m-1",
      ANTHROPIC_API_KEY: "sk-ant-real",
    });
    expect(real.smtpConfigured).toBe(true);
    expect(real.stripeConfigured).toBe(true);
    expect(real.aiConfigured).toBe(true);
    expect(resolveInstanceConfig({ STRIPE_SECRET_KEY: "sk_live_51Hreal" }).stripeConfigured).toBe(false);
  });

  it("lit les sous-traitants déclarés", () => {
    const config = resolveInstanceConfig({
      PROCESSOR_HOSTING_NAME: "Scaleway",
      PROCESSOR_HOSTING_COUNTRY: "France",
      PROCESSOR_HOSTING_ROLE: "Hébergement",
    });
    expect(config.processors.hosting).toEqual({ name: "Scaleway", country: "France", role: "Hébergement" });
    expect(config.processors.smtp).toEqual({ name: null, country: null, role: null });
  });

  it("lit les versions et fichiers légaux", () => {
    const config = resolveInstanceConfig({
      LEGAL_TERMS_VERSION: "2027-01-15",
      LEGAL_PRIVACY_FILE: "/mnt/legal/privacy.md",
      CAPTCHA_ENABLED: "true",
    });
    expect(config.legalVersions).toEqual({ terms: "2027-01-15", privacy: DEFAULT_LEGAL_VERSION });
    expect(config.legalFiles).toEqual({ terms: null, privacy: "/mnt/legal/privacy.md" });
    expect(config.captchaEnabled).toBe(true);
  });
});

const ANTHROPIC_ENV = { AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "m-1", ANTHROPIC_API_KEY: "sk-ant-api03-test" };

describe("configuration IA déclarée (D-12)", () => {
  it("configure l'IA quand le fournisseur, le modèle et la clé sont déclarés", () => {
    const config = resolveInstanceConfig(ANTHROPIC_ENV);
    expect(config.aiConfigured).toBe(true);
    expect(config.ai).toEqual({
      kind: "anthropic",
      provider: "anthropic",
      model: "m-1",
      region: null,
      modelStatus: "untested",
    });
  });

  it("préfère PROCESSOR_AI_NAME au type de fournisseur pour le nom affiché", () => {
    const config = resolveInstanceConfig({ ...ANTHROPIC_ENV, PROCESSOR_AI_NAME: "Fournisseur X" });
    expect(config.ai.provider).toBe("Fournisseur X");
    expect(config.ai.kind).toBe("anthropic");
  });

  it("ne configure pas l'IA sur la seule clé Anthropic", () => {
    const config = resolveInstanceConfig({ ANTHROPIC_API_KEY: "sk-ant-api03-test", KESSEL_AI_MODEL: "m-1" });
    expect(config.aiConfigured).toBe(false);
    expect(config.ai).toEqual({ kind: null, provider: null, model: null, region: null, modelStatus: null });
  });

  it("ne déduit aucun modèle quand KESSEL_AI_MODEL est vide", () => {
    const config = resolveInstanceConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-api03-test" });
    expect(config.aiConfigured).toBe(false);
    expect(config.ai.model).toBeNull();
  });

  it("refuse un type de fournisseur inconnu", () => {
    expect(resolveAiProviderSettings({ ...ANTHROPIC_ENV, AI_PROVIDER: "gpt" })).toBeNull();
    expect(resolveInstanceConfig({ ...ANTHROPIC_ENV, AI_PROVIDER: "gpt" }).aiConfigured).toBe(false);
  });

  it("joint pays et région déclarés, sans rien déduire de l'URL", () => {
    const env = { ...ANTHROPIC_ENV, PROCESSOR_AI_COUNTRY: "France", PROCESSOR_AI_REGION: "Paris" };
    expect(resolveInstanceConfig(env).ai.region).toBe("France, Paris");
    expect(resolveInstanceConfig({ ...ANTHROPIC_ENV, PROCESSOR_AI_COUNTRY: "France" }).ai.region).toBe("France");
    expect(resolveInstanceConfig({ ...ANTHROPIC_ENV, PROCESSOR_AI_REGION: "Paris" }).ai.region).toBe("Paris");
    const openai = { AI_PROVIDER: "openai-compatible", KESSEL_AI_MODEL: "m", AI_BASE_URL: "https://api.exemple.fr/v1" };
    expect(resolveInstanceConfig(openai).ai.region).toBeNull();
  });

  it("résout un fournisseur openai-compatible sans clé", () => {
    const settings = resolveAiProviderSettings({
      AI_PROVIDER: "openai-compatible",
      KESSEL_AI_MODEL: "m",
      AI_BASE_URL: "http://localhost:11434/v1",
    });
    expect(settings).toEqual({ kind: "openai-compatible", model: "m", baseUrl: "http://localhost:11434/v1", awsRegion: null });
  });

  it("résout un fournisseur bedrock avec sa région", () => {
    const settings = resolveAiProviderSettings({ AI_PROVIDER: "bedrock", KESSEL_AI_MODEL: "m", AI_AWS_REGION: "eu-west-3" });
    expect(settings).toEqual({ kind: "bedrock", model: "m", baseUrl: null, awsRegion: "eu-west-3" });
  });

  it("renvoie null quand AI_PROVIDER est vide", () => {
    expect(resolveAiProviderSettings({})).toBeNull();
    expect(resolveAiProviderSettings({ AI_PROVIDER: "  " })).toBeNull();
  });
});

describe("missingAiProviderVars", () => {
  it("renvoie une liste vide quand AI_PROVIDER est vide", () => {
    expect(missingAiProviderVars({})).toEqual([]);
    expect(missingAiProviderVars({ AI_PROVIDER: "", ANTHROPIC_API_KEY: "sk-ant-api03-test" })).toEqual([]);
  });

  it("liste le modèle puis la clé pour anthropic", () => {
    expect(missingAiProviderVars({ AI_PROVIDER: "anthropic" })).toEqual(["KESSEL_AI_MODEL", "ANTHROPIC_API_KEY"]);
    expect(missingAiProviderVars({ AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "m", ANTHROPIC_API_KEY: "changeme-x" })).toEqual([
      "ANTHROPIC_API_KEY",
    ]);
  });

  it("liste AI_BASE_URL pour openai-compatible", () => {
    expect(missingAiProviderVars({ AI_PROVIDER: "openai-compatible", KESSEL_AI_MODEL: "m" })).toEqual(["AI_BASE_URL"]);
  });

  it("liste le modèle puis la région pour bedrock", () => {
    expect(missingAiProviderVars({ AI_PROVIDER: "bedrock" })).toEqual(["KESSEL_AI_MODEL", "AI_AWS_REGION"]);
  });

  it("ne liste rien pour un type inconnu (rejeté ailleurs)", () => {
    expect(missingAiProviderVars({ AI_PROVIDER: "gpt" })).toEqual([]);
  });
});

describe("code d'installation", () => {
  it("normalise : majuscules, espaces et tirets retirés", () => {
    expect(normalizeInstallCode(" abcd-efgh ")).toBe("ABCDEFGH");
  });

  it("formate en deux groupes de quatre", () => {
    expect(formatInstallCode("ABCDEFGH")).toBe("ABCD-EFGH");
  });
});
