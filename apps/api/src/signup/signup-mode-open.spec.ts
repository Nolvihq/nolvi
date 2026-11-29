import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_LEGAL_VERSION } from "@kessel/shared";
import { bootTestApp } from "../test-app";

// Porte d'inscription, mode ouvert (plan 04-06, ONB-03, RGPD-03, D-04, D-23). Postgres réel, un seul boot.

const BOOT_TIMEOUT_MS = 180_000;
const SIGNUP = "/api/auth/sign-up/email";
const PASSWORD = "Sup3r-Secret-Pw!";

describe("signup mode ouvert : acceptation des textes", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  const signup = async (body: Record<string, unknown>): Promise<{ status: number; code?: string; userId?: string }> => {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ouvert", password: PASSWORD, ...body }),
    });
    const json = (await res.json()) as { code?: string; user?: { id: string } };
    return { status: res.status, code: json.code, userId: json.user?.id };
  };

  const countUsersByEmail = async (email: string): Promise<number> => {
    const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE email = ${email}`;
    return rows[0].n;
  };

  beforeAll(async () => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    app = await bootTestApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    logSpy?.mockRestore();
    await app?.stop();
  });

  it("(f) refuse un signup sans acceptTerms, avec false ou avec la chaîne \"true\" (TERMS_REQUIRED, aucun user)", async () => {
    const attempts: [string, Record<string, unknown>][] = [
      ["f1@kessel.example", {}],
      ["f2@kessel.example", { acceptTerms: false }],
      ["f3@kessel.example", { acceptTerms: "true" }],
    ];

    for (const [email, extra] of attempts) {
      const reply = await signup({ email, ...extra });
      expect(reply.status).toBe(400);
      expect(reply.code).toBe("TERMS_REQUIRED");
      expect(await countUsersByEmail(email)).toBe(0);
    }
  });

  it("(g) avec acceptTerms: true, enregistre TERMS et PRIVACY aux versions courantes avec la date", async () => {
    const reply = await signup({ email: "g1@kessel.example", acceptTerms: true });

    expect(reply.status).toBe(200);
    const rows = await app.basePrisma.legalAcceptance.findMany({ where: { userId: reply.userId } });
    expect(rows.map((r) => r.document).sort()).toEqual(["PRIVACY", "TERMS"]);
    for (const row of rows) {
      expect(row.version).toBe(DEFAULT_LEGAL_VERSION);
      expect(row.acceptedAt).toBeInstanceOf(Date);
    }
  });

  it("(g) ne génère ni n'écrit aucun code d'installation en mode ouvert", () => {
    const lines = logSpy.mock.calls.map((args) => String(args[0])).filter((l) => l.includes("Code d'installation"));

    expect(lines).toHaveLength(0);
  });
});
