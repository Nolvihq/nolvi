import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// Garde-fous anti-abus à l'inscription (plan 04-06, D-10) : domaines jetables, captcha demandé avant
// d'être branché. Postgres réel, un seul boot ; CAPTCHA_ENABLED varie entre deux requêtes.

const BOOT_TIMEOUT_MS = 180_000;
const SIGNUP = "/api/auth/sign-up/email";
const PASSWORD = "Sup3r-Secret-Pw!";

describe("signup : domaines jetables et captcha", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let savedCaptcha: string | undefined;

  const signup = async (email: string): Promise<{ status: number; code?: string }> => {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Abus", email, password: PASSWORD, acceptTerms: true }),
    });
    const json = (await res.json()) as { code?: string };
    return { status: res.status, code: json.code };
  };

  const countUsersByEmail = async (email: string): Promise<number> => {
    const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE email = ${email}`;
    return rows[0].n;
  };

  beforeAll(async () => {
    savedCaptcha = process.env.CAPTCHA_ENABLED;
    app = await bootTestApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    if (savedCaptcha === undefined) delete process.env.CAPTCHA_ENABLED;
    else process.env.CAPTCHA_ENABLED = savedCaptcha;
  });

  it("refuse un domaine jetable en 400 DISPOSABLE_EMAIL, sans créer de user", async () => {
    const email = "visiteur@yopmail.com";

    const reply = await signup(email);

    expect(reply.status).toBe(400);
    expect(reply.code).toBe("DISPOSABLE_EMAIL");
    expect(await countUsersByEmail(email)).toBe(0);
  });

  it("accepte une adresse ordinaire", async () => {
    const reply = await signup("visiteur@gmail.com");

    expect(reply.status).toBe(200);
  });

  it("CAPTCHA_ENABLED=true sans vérification branchée refuse l'inscription en 403 CAPTCHA_INVALID", async () => {
    process.env.CAPTCHA_ENABLED = "true";
    const email = "captcha@kessel.example";

    const reply = await signup(email);

    expect(reply.status).toBe(403);
    expect(reply.code).toBe("CAPTCHA_INVALID");
    expect(await countUsersByEmail(email)).toBe(0);
  });
});
