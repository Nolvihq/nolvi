import { describe, expect, it } from "vitest";
import {
  DEFAULT_AI_MODEL,
  DEFAULT_EXPORT_TTL_DAYS,
  DEFAULT_LEGAL_VERSION,
  OPEN_MODE_DEFAULT_QUOTAS,
  formatInstallCode,
  isConfiguredValue,
  normalizeInstallCode,
  parisMonthRange,
  previousParisMonth,
  quotaPeriod,
  quotaResetAt,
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
    expect(config.ai).toEqual({ provider: "Anthropic", model: DEFAULT_AI_MODEL, region: null });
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
      ANTHROPIC_API_KEY: "sk-ant-real",
    });
    expect(real.smtpConfigured).toBe(true);
    expect(real.stripeConfigured).toBe(true);
    expect(real.aiConfigured).toBe(true);
    expect(resolveInstanceConfig({ STRIPE_SECRET_KEY: "sk_live_51Hreal" }).stripeConfigured).toBe(false);
  });

  it("lit le modèle IA, la région et les sous-traitants", () => {
    const config = resolveInstanceConfig({
      KESSEL_AI_MODEL: "claude-test",
      PROCESSOR_AI_COUNTRY: "États-Unis",
      PROCESSOR_HOSTING_NAME: "Scaleway",
      PROCESSOR_HOSTING_COUNTRY: "France",
      PROCESSOR_HOSTING_ROLE: "Hébergement",
    });
    expect(config.ai).toEqual({ provider: "Anthropic", model: "claude-test", region: "États-Unis" });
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

describe("code d'installation", () => {
  it("normalise : majuscules, espaces et tirets retirés", () => {
    expect(normalizeInstallCode(" abcd-efgh ")).toBe("ABCDEFGH");
  });

  it("formate en deux groupes de quatre", () => {
    expect(formatInstallCode("ABCDEFGH")).toBe("ABCD-EFGH");
  });
});
