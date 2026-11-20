import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";

// Porte d'inscription, mode fermé (plan 04-06, ONB-04, D-01, D-02, D-05). Postgres réel, un seul boot.
// Les cas s'enchaînent : le code d'installation est à usage unique, l'état d'un cas conditionne le suivant.

const BOOT_TIMEOUT_MS = 180_000;
const SIGNUP = "/api/auth/sign-up/email";
const PASSWORD = "Sup3r-Secret-Pw!";
const CODE_LOG = /Code d'installation : ([A-Z0-9]{4}-[A-Z0-9]{4})\./;

interface Reply {
  status: number;
  code: string | undefined;
}

describe("signup mode fermé : code d'installation du premier compte", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let installCode = "";
  const leakCandidates: string[] = [];

  const signup = async (body: Record<string, unknown>): Promise<Reply> => {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Premier", password: PASSWORD, ...body }),
    });
    const text = await res.text();
    const headers = JSON.stringify([...res.headers.entries()]);
    leakCandidates.push(`${text}\n${headers}`);
    let code: string | undefined;
    try {
      code = (JSON.parse(text) as { code?: string }).code;
    } catch {
      code = undefined;
    }
    return { status: res.status, code };
  };

  const countUsers = async (): Promise<number> => {
    const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user"`;
    return rows[0].n;
  };

  beforeAll(async () => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    app = await bootTestApp({ signupMode: "closed" });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    logSpy?.mockRestore();
    await app?.stop();
  });

  it("(a) écrit une seule ligne de journal avec le code d'installation au démarrage", () => {
    const lines = logSpy.mock.calls.map((args) => String(args[0])).filter((l) => l.includes("Code d'installation :"));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Kessel : aucun compte n'existe.");
    const match = CODE_LOG.exec(lines[0]);
    expect(match).not.toBeNull();
    installCode = match![1];
  });

  it("(b) refuse un signup sans code, avec un code blanc ou avec un faux code", async () => {
    const attempts: Record<string, unknown>[] = [
      { email: "b1@kessel.example", acceptTerms: true },
      { email: "b2@kessel.example", acceptTerms: true, installCode: "   " },
      { email: "b3@kessel.example", acceptTerms: true, installCode: "ZZZZ-ZZZZ" },
    ];

    for (const attempt of attempts) {
      const reply = await signup(attempt);
      expect(reply.status).toBe(403);
      expect(reply.code).toBe("INSTALL_CODE_INVALID");
    }
    expect(await countUsers()).toBe(0);
  });

  it("(b) un mot de passe de 7 caractères avec le bon code répond 400 et ne consomme pas le code", async () => {
    const reply = await signup({
      email: "short@kessel.example",
      acceptTerms: true,
      installCode,
      password: "Abc1234",
    });

    expect(reply.status).toBe(400);
    expect(reply.code).toBe("PASSWORD_TOO_SHORT");
    expect(await countUsers()).toBe(0);
  });

  it("(c)(h) deux signups simultanés avec le bon code, l'un en minuscules sans tiret : un seul réussit et devient owner", async () => {
    const [first, second] = await Promise.all([
      signup({ email: "h1@kessel.example", acceptTerms: true, installCode }),
      signup({ email: "h2@kessel.example", acceptTerms: true, installCode: installCode.replace("-", "").toLowerCase() }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBe(403);
    expect(await countUsers()).toBe(1);
    const roles = await app.basePrisma.$queryRaw<{ role: string }[]>`SELECT role FROM member`;
    expect(roles).toEqual([{ role: "owner" }]);
  });

  it("(d) tout signup suivant, avec ou sans code, répond 403 SIGNUP_CLOSED", async () => {
    const withCode = await signup({ email: "d1@kessel.example", acceptTerms: true, installCode });
    const withoutCode = await signup({ email: "d2@kessel.example", acceptTerms: true });

    expect(withCode.status).toBe(403);
    expect(withCode.code).toBe("SIGNUP_CLOSED");
    expect(withoutCode.status).toBe(403);
    expect(withoutCode.code).toBe("SIGNUP_CLOSED");
    expect(await countUsers()).toBe(1);
  });

  it("(e) aucune réponse ne contient le code d'installation, ni en corps ni en en-têtes", () => {
    const compact = installCode.replace("-", "");

    expect(installCode).not.toBe("");
    expect(leakCandidates.length).toBeGreaterThan(0);
    for (const candidate of leakCandidates) {
      expect(candidate.toUpperCase()).not.toContain(compact);
      expect(candidate.toUpperCase()).not.toContain(installCode);
    }
  });
});
