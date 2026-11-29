import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { solveChallenge, type Challenge, type Solution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { bootTestApp } from "../test-app";

// Captcha ALTCHA de bout en bout (plan 04-21, ONB-03) : défi servi par l'API, résolu comme le fait le widget,
// vérifié par la porte d'inscription. Postgres réel, un seul boot ; CAPTCHA_ENABLED change entre deux requêtes.

const BOOT_TIMEOUT_MS = 180_000;
const CHALLENGE = "/api/public/altcha/challenge";
const SIGNUP = "/api/auth/sign-up/email";
const PASSWORD = "Sup3r-Secret-Pw!";

describe("signup : captcha ALTCHA", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let savedCaptcha: string | undefined;

  // Même encodage que le widget altcha@3.5.0 : base64(JSON({ challenge: { parameters, signature }, solution })).
  const fetchSolvedPayload = async (): Promise<string> => {
    const res = await fetch(`${app.baseUrl}${CHALLENGE}`);
    expect(res.status).toBe(200);
    const challenge = (await res.json()) as Challenge;
    const solution = (await solveChallenge({ challenge, deriveKey })) as Solution;
    return btoa(
      JSON.stringify({ challenge: { parameters: challenge.parameters, signature: challenge.signature }, solution }),
    );
  };

  const signup = async (email: string, captchaPayload?: string): Promise<{ status: number; code?: string }> => {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Captcha",
        email,
        password: PASSWORD,
        acceptTerms: true,
        ...(captchaPayload === undefined ? {} : { captchaPayload }),
      }),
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
    app = await bootTestApp({ env: { CAPTCHA_ENABLED: "true" } });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    if (savedCaptcha === undefined) delete process.env.CAPTCHA_ENABLED;
    else process.env.CAPTCHA_ENABLED = savedCaptcha;
  });

  it("sert un défi signé qui expire dans 5 minutes, sans cookie et sans mise en cache", async () => {
    const res = await fetch(`${app.baseUrl}${CHALLENGE}`);
    const challenge = (await res.json()) as Challenge;

    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(challenge.parameters.algorithm).toBe("PBKDF2/SHA-256");
    const remaining = (challenge.parameters.expiresAt ?? 0) - Date.now() / 1000;
    expect(remaining).toBeGreaterThan(290);
    expect(remaining).toBeLessThanOrEqual(300);
  });

  it("accepte une inscription avec une solution fraîche, puis refuse son rejeu", async () => {
    const payload = await fetchSolvedPayload();

    const first = await signup("solved@kessel.example", payload);
    const replay = await signup("replay@kessel.example", payload);

    expect(first.status).toBe(200);
    expect(replay.status).toBe(403);
    expect(replay.code).toBe("CAPTCHA_INVALID");
    expect(await countUsersByEmail("replay@kessel.example")).toBe(0);
  });

  it("refuse l'inscription sans captchaPayload", async () => {
    const email = "missing@kessel.example";

    const reply = await signup(email);

    expect(reply.status).toBe(403);
    expect(reply.code).toBe("CAPTCHA_INVALID");
    expect(await countUsersByEmail(email)).toBe(0);
  });

  it("refuse une solution altérée", async () => {
    const email = "tampered@kessel.example";
    const decoded = JSON.parse(atob(await fetchSolvedPayload())) as { solution: Solution };
    decoded.solution.counter += 1;

    const reply = await signup(email, btoa(JSON.stringify(decoded)));

    expect(reply.status).toBe(403);
    expect(reply.code).toBe("CAPTCHA_INVALID");
    expect(await countUsersByEmail(email)).toBe(0);
  });

  it("captcha désactivé : la route de défi répond 404 et l'inscription passe sans charge", async () => {
    process.env.CAPTCHA_ENABLED = "false";

    const challenge = await fetch(`${app.baseUrl}${CHALLENGE}`);
    const reply = await signup("off@kessel.example");

    expect(challenge.status).toBe(404);
    expect(reply.status).toBe(200);
  });
});
