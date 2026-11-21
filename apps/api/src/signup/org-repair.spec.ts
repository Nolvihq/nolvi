import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { bootTestApp } from "../test-app";

// Une seule org par compte et réparation d'un compte sans org (plan 04-06, D-10, Pitfall 3 et 16, T-04-20, T-04-23).
// Un seul boot SANS route de harnais de création d'org : on teste les routes réelles de Better Auth.

const BOOT_TIMEOUT_MS = 180_000;
const PASSWORD = "Sup3r-Secret-Pw!";
const JSON_HEADERS = { "content-type": "application/json", origin: "http://localhost" };

function setCookieToHeader(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("une seule org par compte, réparation d'un compte sans org", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let pool: Pool;
  let ensureUserOrganization: typeof import("@kessel/auth").ensureUserOrganization;

  const post = (path: string, body: Record<string, unknown>, cookie = "") =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });

  const signup = async (email: string): Promise<{ cookie: string; userId: string; orgId: string }> => {
    const res = await post("/api/auth/sign-up/email", { name: "Repair", email, password: PASSWORD, acceptTerms: true });
    expect(res.status).toBe(200);
    const cookie = setCookieToHeader(res);
    const json = (await res.json()) as { user: { id: string } };
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`SELECT "organizationId" FROM member WHERE "userId" = ${json.user.id}`;
    return { cookie, userId: json.user.id, orgId: rows[0].organizationId };
  };

  const countOrgs = async (): Promise<number> => {
    const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM organization`;
    return rows[0].n;
  };

  beforeAll(async () => {
    app = await bootTestApp({ allowOrgCreateRoute: false });
    // Import dynamique : @kessel/auth lit DATABASE_URL à l'import, fixée par bootTestApp.
    ({ ensureUserOrganization } = await import("@kessel/auth"));
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await pool?.end();
    await app?.stop();
  });

  it("POST /api/auth/organization/create avec session répond 403 et ne crée aucune org", async () => {
    const owner = await signup("create-route@kessel.example");
    const before = await countOrgs();

    const res = await post("/api/auth/organization/create", { name: "Seconde org", slug: "seconde-org" }, owner.cookie);

    expect(res.status).toBe(403);
    expect(await countOrgs()).toBe(before);
  });

  it("la suppression d'org et la suppression de compte natives de Better Auth ne suppriment rien", async () => {
    const owner = await signup("native-delete@kessel.example");

    const orgDelete = await post("/api/auth/organization/delete", { organizationId: owner.orgId }, owner.cookie);
    const userDelete = await post("/api/auth/delete-user", { password: PASSWORD }, owner.cookie);

    expect(orgDelete.ok).toBe(false);
    expect(userDelete.ok).toBe(false);
    const orgs = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM organization WHERE id = ${owner.orgId}`;
    const users = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE id = ${owner.userId}`;
    expect(orgs[0].n).toBe(1);
    expect(users[0].n).toBe(1);
  });

  it("un compte sans adhésion reçoit son org, son adhésion owner et son org active à la connexion", async () => {
    const email = "repair@kessel.example";
    const owner = await signup(email);
    await app.basePrisma.$executeRaw`DELETE FROM member WHERE "userId" = ${owner.userId}`;
    await app.basePrisma.$executeRaw`DELETE FROM organization WHERE id = ${owner.orgId}`;

    const login = await post("/api/auth/sign-in/email", { email, password: PASSWORD });
    expect(login.status).toBe(200);
    const cookie = setCookieToHeader(login);

    const members = await app.basePrisma.$queryRaw<{ organizationId: string; role: string }[]>`SELECT "organizationId", role FROM member WHERE "userId" = ${owner.userId}`;
    expect(members).toHaveLength(1);
    expect(members[0].role).toBe("owner");
    const sessions = await app.basePrisma.$queryRaw<{ activeOrganizationId: string | null }[]>`SELECT "activeOrganizationId" FROM session WHERE "userId" = ${owner.userId} ORDER BY "createdAt" DESC LIMIT 1`;
    expect(sessions[0].activeOrganizationId).toBe(members[0].organizationId);
    const settings = await fetch(`${app.baseUrl}/api/orgs/me/settings`, { headers: { cookie } });
    expect(settings.status).toBe(200);
  });

  it("ensureUserOrganization appelé deux fois pour le même user ne crée qu'une org et qu'une adhésion", async () => {
    const owner = await signup("twice@kessel.example");
    await app.basePrisma.$executeRaw`DELETE FROM member WHERE "userId" = ${owner.userId}`;
    await app.basePrisma.$executeRaw`DELETE FROM organization WHERE id = ${owner.orgId}`;
    const input = { userId: owner.userId, name: "Twice" };

    const [first, second] = await Promise.all([ensureUserOrganization(pool, input), ensureUserOrganization(pool, input)]);
    const third = await ensureUserOrganization(pool, input);

    expect(second).toBe(first);
    expect(third).toBe(first);
    const members = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM member WHERE "userId" = ${owner.userId}`;
    expect(members[0].n).toBe(1);
  });

  it("un signup dont la création d'org échoue garde les 2 lignes LegalAcceptance, la réparation ne les duplique pas", async () => {
    const email = "org-fails@kessel.example";
    await app.basePrisma.$executeRawUnsafe(
      `CREATE FUNCTION fail_org_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'org insert refused'; END; $$ LANGUAGE plpgsql`,
    );
    await app.basePrisma.$executeRawUnsafe(
      `CREATE TRIGGER fail_org_insert BEFORE INSERT ON organization FOR EACH ROW EXECUTE FUNCTION fail_org_insert()`,
    );
    try {
      await post("/api/auth/sign-up/email", { name: "Fails", email, password: PASSWORD, acceptTerms: true });
    } finally {
      await app.basePrisma.$executeRawUnsafe(`DROP TRIGGER fail_org_insert ON organization`);
      await app.basePrisma.$executeRawUnsafe(`DROP FUNCTION fail_org_insert()`);
    }

    const users = await app.basePrisma.$queryRaw<{ id: string }[]>`SELECT id FROM "user" WHERE email = ${email}`;
    expect(users).toHaveLength(1);
    const accepted = async (): Promise<string[]> => {
      const rows = await app.basePrisma.$queryRaw<{ document: string }[]>`SELECT document::text AS document FROM "LegalAcceptance" WHERE "userId" = ${users[0].id}`;
      return rows.map((r) => r.document).sort();
    };
    expect(await accepted()).toEqual(["PRIVACY", "TERMS"]);

    const login = await post("/api/auth/sign-in/email", { email, password: PASSWORD });
    expect(login.status).toBe(200);
    expect(await accepted()).toEqual(["PRIVACY", "TERMS"]);
  });

  it("un signup dont l'écriture de l'acceptation échoue aboutit sans relancer l'erreur : code consommé, org créée, état d'accès en attente des conditions", async () => {
    const email = "acceptance-fails@kessel.example";
    const { armInstallCode, isInstallCodeArmed } = await import("@kessel/auth");
    armInstallCode(() => undefined);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await app.basePrisma.$executeRawUnsafe(
      `CREATE FUNCTION fail_acceptance_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'acceptance insert refused'; END; $$ LANGUAGE plpgsql`,
    );
    await app.basePrisma.$executeRawUnsafe(
      `CREATE TRIGGER fail_acceptance_insert BEFORE INSERT ON "LegalAcceptance" FOR EACH ROW EXECUTE FUNCTION fail_acceptance_insert()`,
    );
    let res: Response;
    try {
      res = await post("/api/auth/sign-up/email", { name: "Fails", email, password: PASSWORD, acceptTerms: true });
    } finally {
      await app.basePrisma.$executeRawUnsafe(`DROP TRIGGER fail_acceptance_insert ON "LegalAcceptance"`);
      await app.basePrisma.$executeRawUnsafe(`DROP FUNCTION fail_acceptance_insert()`);
    }

    const ours = errors.mock.calls.filter(([line]) => String(line).startsWith("Kessel"));
    errors.mockRestore();
    expect(res.status).toBe(200);
    expect(isInstallCodeArmed()).toBe(false);
    expect(ours).toHaveLength(1);
    expect(JSON.stringify(ours)).not.toContain("acceptance insert refused");
    const users = await app.basePrisma.$queryRaw<{ id: string }[]>`SELECT id FROM "user" WHERE email = ${email}`;
    expect(users).toHaveLength(1);
    const members = await app.basePrisma.$queryRaw<{ role: string }[]>`SELECT role FROM member WHERE "userId" = ${users[0].id}`;
    expect(members).toEqual([{ role: "owner" }]);
    const accepted = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "LegalAcceptance" WHERE "userId" = ${users[0].id}`;
    expect(accepted[0].n).toBe(0);
    // RGPD-03 : sans acceptation, l'écran bloquant du plan 12 prend le relais.
    const access = await fetch(`${app.baseUrl}/api/me/access`, { headers: { cookie: setCookieToHeader(res) } });
    expect(access.status).toBe(200);
    const state = (await access.json()) as { isFirstAcceptance: boolean; pendingTerms: { document: string }[] };
    expect(state.isFirstAcceptance).toBe(true);
    expect(state.pendingTerms).toHaveLength(2);
  });

  it("les invitations du plugin organization sont fermées : invite-member et accept-invitation répondent 403, aucune 2e adhésion", async () => {
    const owner = await signup("inviter@kessel.example");
    const guest = await signup("guest@kessel.example");

    const invite = await post(
      "/api/auth/organization/invite-member",
      { email: "guest@kessel.example", role: "member", organizationId: owner.orgId },
      owner.cookie,
    );
    // Une invitation posée en base ne doit pas pouvoir être acceptée non plus.
    const invitationId = "11111111-2222-3333-4444-555555555555";
    await app.basePrisma.$executeRaw`INSERT INTO invitation (id, "organizationId", email, role, status, "expiresAt", "inviterId")
      VALUES (${invitationId}, ${owner.orgId}, 'guest@kessel.example', 'member', 'pending', now() + interval '1 day', ${owner.userId})`;
    const accept = await post("/api/auth/organization/accept-invitation", { invitationId }, guest.cookie);

    expect(invite.status).toBe(403);
    expect(accept.status).toBe(403);
    const members = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM member WHERE "userId" = ${guest.userId}`;
    expect(members[0].n).toBe(1);
    const invitations = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM invitation WHERE "organizationId" = ${owner.orgId}`;
    expect(invitations[0].n).toBe(1);
  });

  it("organization/update répond 403 et laisse l'org inchangée (contourne la validation du DTO de réglages)", async () => {
    const owner = await signup("updater@kessel.example");
    const before = await app.basePrisma.$queryRaw<{ name: string; slug: string; logo: string | null }[]>`SELECT name, slug, logo FROM organization WHERE id = ${owner.orgId}`;

    const res = await post(
      "/api/auth/organization/update",
      { organizationId: owner.orgId, data: { name: "Détournée", slug: "detournee", logo: "javascript:alert(1)" } },
      owner.cookie,
    );

    expect(res.status).toBe(403);
    const after = await app.basePrisma.$queryRaw<{ name: string; slug: string; logo: string | null }[]>`SELECT name, slug, logo FROM organization WHERE id = ${owner.orgId}`;
    expect(after[0]).toEqual(before[0]);
  });
});
