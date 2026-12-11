import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { DEFAULT_LEGAL_VERSION, type PublicSignupConfigDto } from "@nolvi/shared";
import { bootTestApp } from "../test-app";

// GET /api/public/signup-config (plan 04-03) : config publique lue par requête (env + comptage réel
// des users). Postgres réel. Un seul boot ; les cas changent process.env entre deux requêtes.

const BOOT_TIMEOUT_MS = 180_000;
const URL_PATH = "/api/public/signup-config";
const DTO_KEYS = [
  "ai",
  "captchaEnabled",
  "demoAccount",
  "firstAccount",
  "mode",
  "privacyVersion",
  "signupOpen",
  "smtpConfigured",
  "termsVersion",
];
const TOUCHED_ENV = [
  "SIGNUP_MODE",
  "AI_PROVIDER",
  "NOLVI_AI_MODEL",
  "ANTHROPIC_API_KEY",
  "PROCESSOR_AI_NAME",
  "PROCESSOR_AI_COUNTRY",
  "PROCESSOR_AI_REGION",
  "LEGAL_TERMS_VERSION",
  "LEGAL_PRIVACY_VERSION",
  "INSTALL_CODE",
  "DEMO_ACCOUNT_EMAIL",
  "DEMO_ACCOUNT_PASSWORD",
];

describe("GET /api/public/signup-config", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  const saved = new Map<string, string | undefined>();

  const readConfig = async (): Promise<{ status: number; body: PublicSignupConfigDto }> => {
    const res = await fetch(`${app.baseUrl}${URL_PATH}`);
    return { status: res.status, body: (await res.json()) as PublicSignupConfigDto };
  };

  beforeAll(async () => {
    app = await bootTestApp({ env: { AI_PROVIDER: undefined, ANTHROPIC_API_KEY: undefined } });
    for (const key of TOUCHED_ENV) saved.set(key, process.env[key]);
    process.env.INSTALL_CODE = "SECRETCODE-DO-NOT-LEAK";
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("répond sans session avec la config par défaut du harnais et exactement les clés du DTO", async () => {
    const { status, body } = await readConfig();

    expect(status).toBe(200);
    expect(body).toMatchObject({
      mode: "open",
      signupOpen: true,
      firstAccount: false,
      smtpConfigured: false,
      captchaEnabled: false,
      termsVersion: DEFAULT_LEGAL_VERSION,
      privacyVersion: DEFAULT_LEGAL_VERSION,
      ai: null,
      demoAccount: null,
    });
    expect(Object.keys(body).sort()).toEqual(DTO_KEYS);
    expect(JSON.stringify(body)).not.toContain("SECRETCODE");
  });

  it("interdit la mise en cache de la réponse (Cache-Control: no-store)", async () => {
    const res = await fetch(`${app.baseUrl}${URL_PATH}`);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("mode fermé : ouvre l'inscription au premier compte seulement", async () => {
    process.env.SIGNUP_MODE = "closed";

    const empty = await readConfig();
    expect(empty.body.mode).toBe("closed");
    expect(empty.body.signupOpen).toBe(true);
    expect(empty.body.firstAccount).toBe(true);

    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query(
        `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
         VALUES ('first-owner', 'first-owner', 'first-owner@example.test', true, now(), now())`,
      );
    } finally {
      await client.end();
    }

    const taken = await readConfig();
    expect(taken.body.signupOpen).toBe(false);
    expect(taken.body.firstAccount).toBe(false);
  });

  it("mode ouvert avec un user existant : inscription ouverte, pas de premier compte", async () => {
    process.env.SIGNUP_MODE = "open";

    const { body } = await readConfig();

    expect(body.signupOpen).toBe(true);
    expect(body.firstAccount).toBe(false);
  });

  it("expose le fournisseur et la région IA déclarés quand l'IA est configurée", async () => {
    process.env.AI_PROVIDER = "anthropic";
    process.env.NOLVI_AI_MODEL = "claude-test";
    process.env.ANTHROPIC_API_KEY = "sk-ant-api03-test";
    process.env.PROCESSOR_AI_NAME = "Fournisseur X";
    process.env.PROCESSOR_AI_COUNTRY = "États-Unis";
    process.env.PROCESSOR_AI_REGION = "Virginie";

    const { body } = await readConfig();

    expect(body.ai).toEqual({ provider: "Fournisseur X", region: "États-Unis, Virginie" });
  });

  it("n'expose aucun fournisseur IA avec la seule clé Anthropic, sans AI_PROVIDER", async () => {
    delete process.env.AI_PROVIDER;
    process.env.ANTHROPIC_API_KEY = "sk-ant-api03-test";
    process.env.NOLVI_AI_MODEL = "claude-test";

    const { body } = await readConfig();

    expect(body.ai).toBeNull();
  });

  it("suit la version des CGU de l'env à chaque requête", async () => {
    process.env.LEGAL_TERMS_VERSION = "2026-12-01";

    const { body } = await readConfig();

    expect(body.termsVersion).toBe("2026-12-01");
    expect(body.privacyVersion).toBe(DEFAULT_LEGAL_VERSION);
  });

  it("expose le compte de démonstration seulement quand les deux variables sont renseignées", async () => {
    process.env.DEMO_ACCOUNT_EMAIL = "demo@example.com";
    delete process.env.DEMO_ACCOUNT_PASSWORD;
    expect((await readConfig()).body.demoAccount).toBeNull();

    process.env.DEMO_ACCOUNT_PASSWORD = "NolviDemo2026";
    expect((await readConfig()).body.demoAccount).toEqual({ email: "demo@example.com", password: "NolviDemo2026" });

    delete process.env.DEMO_ACCOUNT_EMAIL;
    delete process.env.DEMO_ACCOUNT_PASSWORD;
    expect((await readConfig()).body.demoAccount).toBeNull();
  });
});
