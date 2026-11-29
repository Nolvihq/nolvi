import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { TEST_PASSWORD } from "../test-helpers/time-fixtures";

// Sans SMTP (D-03) : une instance fermée ne peut pas vérifier d'email, le compte est actif d'office
// et la session est renvoyée au signup (le web n'appelle pas signIn ensuite). Postgres réel, un seul boot.

const BOOT_TIMEOUT_MS = 180_000;
const SIGNUP = "/api/auth/sign-up/email";

describe("signup sans SMTP : compte actif d'office", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;

  beforeAll(async () => {
    app = await bootTestApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("renvoie un jeton et un cookie de session, marque l'email vérifié et n'envoie aucun email de vérification", async () => {
    const email = "nosmtp@kessel.test";

    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ acceptTerms: true, email, password: TEST_PASSWORD, name: "Sans SMTP" }),
    });
    const body = (await res.json()) as { token: string | null };

    expect(res.status).toBe(200);
    expect(body.token).toEqual(expect.any(String));
    expect(res.headers.get("set-cookie")).toContain("session_token");
    const rows = await app.basePrisma.$queryRaw<{ v: boolean }[]>`SELECT "emailVerified" AS v FROM "user" WHERE email = ${email}`;
    expect(rows[0].v).toBe(true);
    expect(app.fakeMailer.sent.filter((m) => m.meta.kind === "verify-email")).toHaveLength(0);
  });
});
