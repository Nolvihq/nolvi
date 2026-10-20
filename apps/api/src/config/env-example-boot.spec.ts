import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Logger } from "@nestjs/common";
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
    expect(input.SMTP_HOST).toBe("");
    expect(input.MAIL_FROM).toBe("");
    expect(input.PAYMENT_LINK_SECRET).toBe("");
    const result = envValidationSchema.validate(input);
    expect(result.error).toBeUndefined();
  });
});

describe("boot réel avec les valeurs vides de .env.example", () => {
  const saved = new Map<string, string | undefined>();
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let warn: ReturnType<typeof vi.spyOn>;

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
    app = await bootTestApp();
  }, 120_000);

  afterAll(async () => {
    warn?.mockRestore();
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

  it("émet exactement un avertissement PAYMENT_LINK_SECRET absent", () => {
    const matching = warn.mock.calls.filter((call) => String(call[0]).includes("PAYMENT_LINK_SECRET absent"));
    expect(matching).toHaveLength(1);
  });
});
