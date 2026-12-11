import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Logger } from "@nestjs/common";
import { resolveInstanceConfig } from "@nolvi/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { envValidationSchema } from "./env.validation";

// Blocker révision 1 : une instance mise à jour avec les valeurs vides de `.env.example` doit démarrer.
// Aucune variable optionnelle vide ne doit provoquer un refus de boot (T-01-71).

const ENV_EXAMPLE_PATH = resolve(__dirname, "../../../../.env.example");

function parseEnvExample(): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of readFileSync(ENV_EXAMPLE_PATH, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!match) continue;
    entries[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
  }
  return entries;
}

describe(".env.example", () => {
  it("passe envValidationSchema avec ses valeurs vides conservées vides", () => {
    const fromExample = parseEnvExample();
    // Secrets requis factices : .env.example porte des placeholders trop courts ou volontairement non valides.
    const input = {
      ...fromExample,
      BETTER_AUTH_SECRET: "a".repeat(32),
      PORTAL_JWT_SECRET: "a".repeat(32),
      WEBHOOK_ENCRYPTION_KEY: "a".repeat(64),
    };
    expect(fromExample.SMTP_HOST).toBe("");
    expect(fromExample.MAIL_FROM).toBe("");
    expect(fromExample.PAYMENT_LINK_SECRET).toBe("");
    const result = envValidationSchema.validate(input);
    expect(result.error).toBeUndefined();
  });
});

// Variables de la phase 4 (inscription, onboarding, RGPD) : chacune doit figurer dans .env.example.
const PHASE_4_KEYS = [
  "SIGNUP_MODE",
  "CAPTCHA_ENABLED",
  "QUOTA_AI_PER_MONTH",
  "QUOTA_PDF_PER_MONTH",
  "LEGAL_TERMS_VERSION",
  "LEGAL_PRIVACY_VERSION",
  "LEGAL_TERMS_FILE",
  "LEGAL_PRIVACY_FILE",
  "EXPORT_TTL_DAYS",
  ...["HOSTING", "SMTP", "STRIPE", "AI"].flatMap((key) =>
    ["NAME", "COUNTRY", "ROLE"].map((field) => `PROCESSOR_${key}_${field}`),
  ),
  "AI_PROVIDER",
  "ANTHROPIC_API_KEY",
  "NOLVI_AI_MODEL",
  "AI_BASE_URL",
  "AI_API_KEY",
  "AI_AWS_REGION",
  "PROCESSOR_AI_REGION",
  "APP_ORIGIN",
];

const REQUIRED_SECRETS = {
  BETTER_AUTH_SECRET: "a".repeat(32),
  PORTAL_JWT_SECRET: "a".repeat(32),
  WEBHOOK_ENCRYPTION_KEY: "a".repeat(64),
};

describe(".env.example, variables de la phase 4", () => {
  it("déclare chaque variable de la phase, SIGNUP_MODE valant closed", () => {
    const fromExample = parseEnvExample();
    for (const key of PHASE_4_KEYS) expect(fromExample, key).toHaveProperty(key);
    expect(fromExample.SIGNUP_MODE).toBe("closed");
  });

  it("garde vides les variables facultatives de la phase et passe la validation", () => {
    const fromExample = parseEnvExample();
    expect(fromExample.PROCESSOR_AI_COUNTRY).toBe("");
    // D-12 : aucun fournisseur ni modèle d'IA par défaut dans l'exemple.
    expect(fromExample.AI_PROVIDER).toBe("");
    expect(fromExample.NOLVI_AI_MODEL).toBe("");
    expect(fromExample.QUOTA_AI_PER_MONTH).toBe("");
    const result = envValidationSchema.validate({ ...fromExample, ...REQUIRED_SECRETS });
    expect(result.error).toBeUndefined();
    expect(result.value.SIGNUP_MODE).toBe("closed");
    expect(result.value.EXPORT_TTL_DAYS).toBe(7);
  });

  it("déclare MCP_OAUTH_REDIRECT_URIS vide (redirections OAuth supplémentaires, MCP-04)", () => {
    expect(parseEnvExample()).toHaveProperty("MCP_OAUTH_REDIRECT_URIS", "");
  });

  it("refuse un mode d'inscription inconnu", () => {
    const result = envValidationSchema.validate({ ...parseEnvExample(), ...REQUIRED_SECRETS, SIGNUP_MODE: "invite" });
    expect(result.error?.message).toContain("SIGNUP_MODE");
  });

  it("refuse une version de texte légal qui n'est pas au format AAAA-MM-JJ", () => {
    const result = envValidationSchema.validate({
      ...parseEnvExample(),
      ...REQUIRED_SECRETS,
      LEGAL_TERMS_VERSION: "20-11-2026",
    });
    expect(result.error?.message).toContain("LEGAL_TERMS_VERSION");
  });
});

describe("boot réel avec les valeurs vides de .env.example", () => {
  const saved = new Map<string, string | undefined>();
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let warn: ReturnType<typeof vi.spyOn>;
  let info: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    const emptyKeys = Object.entries(parseEnvExample())
      .filter(([, value]) => value === "")
      .map(([key]) => key);
    for (const key of emptyKeys) {
      saved.set(key, process.env[key]);
      process.env[key] = "";
    }
    // Garantit le cas PROD-02 : secret de lien de paiement vide.
    if (!saved.has("PAYMENT_LINK_SECRET")) saved.set("PAYMENT_LINK_SECRET", process.env.PAYMENT_LINK_SECRET);
    process.env.PAYMENT_LINK_SECRET = "";
    warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    info = vi.spyOn(Logger.prototype, "log");
    app = await bootTestApp();
  }, 120_000);

  afterAll(async () => {
    warn?.mockRestore();
    info?.mockRestore();
    await app?.stop();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("démarre et répond 200 sur /health", async () => {
    const res = await fetch(`${app.baseUrl}/health`);
    expect(res.status).toBe(200);
  });

  it("démarre avec l'IA non configurée : fournisseur et modèle null", () => {
    const config = resolveInstanceConfig(process.env);
    expect(config.aiConfigured).toBe(false);
    expect(config.ai).toEqual({ kind: null, provider: null, model: null, region: null, modelStatus: null });
  });

  it("émet exactement un avertissement PAYMENT_LINK_SECRET absent", () => {
    const matching = warn.mock.calls.filter((call: unknown[]) => String(call[0]).includes("PAYMENT_LINK_SECRET absent"));
    expect(matching).toHaveLength(1);
  });

  it("reste en édition libre : une seule ligne Edition, de niveau info, et aucun avertissement Edition", () => {
    // Nest range le contexte dans l'instance du Logger (this.context), pas dans les arguments : on lit mock.contexts.
    const fromEdition = (spy: ReturnType<typeof vi.spyOn>): string[] =>
      spy.mock.calls
        .filter((_call: unknown[], index: number) => (spy.mock.contexts[index] as { context?: string }).context === "Edition")
        .map((call: unknown[]) => String(call[0]));
    const infoLines = fromEdition(info);
    expect(infoLines).toHaveLength(1);
    expect(infoLines[0]).toContain("free edition");
    expect(fromEdition(warn)).toHaveLength(0);
  });
});
