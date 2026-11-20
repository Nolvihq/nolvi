import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e taux horaire projet (G1, D-01..D-04, T-07-07..T-07-10) — Postgres RÉEL, vrai membre (addMember).
//
// Prouve :
//  - D-01/D-03 : GET /api/projects(/:id) expose hourlyRate "100.00" ; lisible par un member.
//  - D-02 : PATCH /:id/hourly-rate owner 200, member réel 403, anonyme 401, autre org 404 ;
//           PATCH /:id (statut) reste 200 pour un member.
//  - T-07-09 : valeurs hors format Decimal (3 décimales, texte, négatif) -> 400.
//  - D-04 : rattrapage des seules saisies hourlyRate 0 ET invoicedAt null, rejouable.

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const ENTRY_DATE = "2026-03-10";
const ENTRY_MINUTES = 60;

type App = Awaited<ReturnType<typeof bootTestApp>>;

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e PATCH /api/projects/:id/hourly-rate (owner-only, rattrapage D-04 — real Postgres)", () => {
  let app: App;
  let ownerCookie: string;
  let ownerUserId: string;
  let memberCookie: string;
  let otherOrgCookie: string;
  let orgId: string;

  async function signup(label: string): Promise<{ cookie: string; userId: string }> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`,
        password: "Sup3r-Secret-Pw!",
        name: label,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const body = (await res.json()) as { user: { id: string } };
    return { cookie: cookieFrom(res), userId: body.user.id };
  }

  async function setActive(cookie: string, organizationId: string): Promise<void> {
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId }),
    });
  }

  async function createOrgFor(cookie: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name,
        slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(cookie, id);
    return id;
  }

  /** Projet neuf à hourlyRate 0.00 (défaut schéma, comme le spin-up). */
  async function seedProject(): Promise<string> {
    const contact = await app.forOrg(orgId).contact.create({
      data: { name: "Client", email: `c-${Date.now()}-${Math.random()}@rate-e2e.test` } as never,
    });
    const deal = await app.forOrg(orgId).deal.create({
      data: { title: "Deal", contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await app.forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: "Proposition",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await app.forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: "Projet taux",
        budgetSnapshot: { total: "5000.00" },
      } as never,
    });
    return (project as { id: string }).id;
  }

  async function seedEntry(
    projectId: string,
    data: { hourlyRate: string; invoicedAt?: Date | null; billable?: boolean },
  ): Promise<string> {
    const entry = await app.basePrisma.timeEntry.create({
      data: {
        orgId,
        projectId,
        userId: ownerUserId,
        date: new Date(`${ENTRY_DATE}T00:00:00.000Z`),
        durationMinutes: ENTRY_MINUTES,
        status: "APPROVED",
        billable: data.billable ?? true,
        hourlyRate: data.hourlyRate,
        invoicedAt: data.invoicedAt ?? null,
      } as never,
    });
    return entry.id;
  }

  async function rateOf(entryId: string): Promise<string> {
    const row = await app.basePrisma.timeEntry.findUniqueOrThrow({ where: { id: entryId } });
    return row.hourlyRate.toFixed(2);
  }

  function patchRate(projectId: string, cookie: string | undefined, hourlyRate: unknown): Promise<Response> {
    return fetch(`${app.baseUrl}/api/projects/${projectId}/hourly-rate`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({ hourlyRate }),
    });
  }

  function getProject(projectId: string, cookie: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/projects/${projectId}`, { headers: { cookie } });
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });

    const owner = await signup("rate-owner");
    ownerCookie = owner.cookie;
    ownerUserId = owner.userId;
    orgId = await createOrgFor(ownerCookie, "RateOrg");

    const member = await signup("rate-member");
    memberCookie = member.cookie;
    await app.auth.api.addMember({
      body: { userId: member.userId, organizationId: orgId, role: "member" },
      headers: new Headers({ cookie: ownerCookie }),
    });
    await setActive(memberCookie, orgId);

    const other = await signup("rate-other");
    otherOrgCookie = other.cookie;
    await createOrgFor(otherOrgCookie, "RateOtherOrg");
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("lecture (D-01, D-03)", () => {
    it("GET /:id owner -> hourlyRate \"0.00\" pour un projet neuf", async () => {
      const projectId = await seedProject();
      const res = await getProject(projectId, ownerCookie);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { hourlyRate: string }).hourlyRate).toBe("0.00");
    });

    it("GET /:id et GET liste, member réel -> 200 avec hourlyRate présent", async () => {
      const projectId = await seedProject();
      await patchRate(projectId, ownerCookie, "100");

      const one = await getProject(projectId, memberCookie);
      expect(one.status).toBe(200);
      expect(((await one.json()) as { hourlyRate: string }).hourlyRate).toBe("100.00");

      const list = await fetch(`${app.baseUrl}/api/projects`, { headers: { cookie: memberCookie } });
      expect(list.status).toBe(200);
      const items = (await list.json()) as Array<{ id: string; hourlyRate: string }>;
      expect(items.find((p) => p.id === projectId)?.hourlyRate).toBe("100.00");
    });
  });

  describe("RBAC et IDOR (D-02, T-07-07, T-07-08)", () => {
    it("owner -> 200 et taux normalisé à 2 décimales", async () => {
      const projectId = await seedProject();
      const res = await patchRate(projectId, ownerCookie, "120.5");
      expect(res.status).toBe(200);
      expect(((await res.json()) as { hourlyRate: string }).hourlyRate).toBe("120.50");

      const reread = await getProject(projectId, ownerCookie);
      expect(((await reread.json()) as { hourlyRate: string }).hourlyRate).toBe("120.50");
    });

    it("membre réel (role member) -> 403 et taux inchangé", async () => {
      const projectId = await seedProject();
      const res = await patchRate(projectId, memberCookie, "120.00");
      expect(res.status).toBe(403);
      const row = await app.basePrisma.project.findUniqueOrThrow({ where: { id: projectId } });
      expect(row.hourlyRate.toFixed(2)).toBe("0.00");
    });

    it("anonyme -> 401", async () => {
      const projectId = await seedProject();
      const res = await patchRate(projectId, undefined, "120.00");
      expect(res.status).toBe(401);
    });

    it("projet d'une autre org -> 404 et taux inchangé", async () => {
      const projectId = await seedProject();
      const res = await patchRate(projectId, otherOrgCookie, "120.00");
      expect(res.status).toBe(404);
      const row = await app.basePrisma.project.findUniqueOrThrow({ where: { id: projectId } });
      expect(row.hourlyRate.toFixed(2)).toBe("0.00");
    });

    it("PATCH /:id statut COMPLETED par un member -> 200 (inchangé, D-02)", async () => {
      const projectId = await seedProject();
      const res = await fetch(`${app.baseUrl}/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: memberCookie },
        body: JSON.stringify({ status: "COMPLETED" }),
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { status: string }).status).toBe("COMPLETED");
    });
  });

  describe("validation (T-07-09)", () => {
    it.each([
      ["3 décimales", "12.345"],
      ["texte", "abc"],
      ["négatif", "-1"],
      ["virgule", "12,5"],
      ["vide", ""],
      ["8 chiffres entiers", "12345678"],
      ["nombre JSON", 120],
    ])("%s -> 400", async (_label, value) => {
      const projectId = await seedProject();
      const res = await patchRate(projectId, ownerCookie, value);
      expect(res.status).toBe(400);
    });
  });

  describe("rattrapage des saisies sentinelles (D-04, T-07-10)", () => {
    it("ne touche que hourlyRate 0 ET invoicedAt null", async () => {
      const projectId = await seedProject();
      const a = await seedEntry(projectId, { hourlyRate: "0" });
      const b = await seedEntry(projectId, { hourlyRate: "80.00" });
      const c = await seedEntry(projectId, { hourlyRate: "0", invoicedAt: new Date("2026-03-11T00:00:00.000Z") });

      const res = await patchRate(projectId, ownerCookie, "120.00");
      expect(res.status).toBe(200);

      expect(await rateOf(a)).toBe("120.00");
      expect(await rateOf(b)).toBe("80.00");
      expect(await rateOf(c)).toBe("0.00");
    });

    it("rattrape aussi une saisie non billable et un projet COMPLETED", async () => {
      const projectId = await seedProject();
      const nonBillable = await seedEntry(projectId, { hourlyRate: "0", billable: false });
      await app.basePrisma.project.update({ where: { id: projectId }, data: { status: "COMPLETED" } });

      const res = await patchRate(projectId, ownerCookie, "90.00");
      expect(res.status).toBe(200);
      expect(await rateOf(nonBillable)).toBe("90.00");
    });

    it("ne touche pas les saisies d'un autre projet de la même org", async () => {
      const projectId = await seedProject();
      const otherProjectId = await seedProject();
      const mine = await seedEntry(projectId, { hourlyRate: "0" });
      const theirs = await seedEntry(otherProjectId, { hourlyRate: "0" });

      await patchRate(projectId, ownerCookie, "120.00");

      expect(await rateOf(mine)).toBe("120.00");
      expect(await rateOf(theirs)).toBe("0.00");
    });

    it("taux 0 après 120.00 : 200, aucune saisie modifiée", async () => {
      const projectId = await seedProject();
      const a = await seedEntry(projectId, { hourlyRate: "0" });
      await patchRate(projectId, ownerCookie, "120.00");
      expect(await rateOf(a)).toBe("120.00");

      const res = await patchRate(projectId, ownerCookie, "0");
      expect(res.status).toBe(200);
      expect(((await res.json()) as { hourlyRate: string }).hourlyRate).toBe("0.00");
      expect(await rateOf(a)).toBe("120.00");
    });

    it("taux 0 sur projet neuf : aucune saisie écrite", async () => {
      const projectId = await seedProject();
      const a = await seedEntry(projectId, { hourlyRate: "0" });
      const res = await patchRate(projectId, ownerCookie, "0");
      expect(res.status).toBe(200);
      expect(await rateOf(a)).toBe("0.00");
    });

    it("rejouable : un second PATCH identique rattrape une nouvelle saisie à 0", async () => {
      const projectId = await seedProject();
      await seedEntry(projectId, { hourlyRate: "0" });
      await patchRate(projectId, ownerCookie, "120.00");

      const d = await seedEntry(projectId, { hourlyRate: "0" });
      const res = await patchRate(projectId, ownerCookie, "120.00");
      expect(res.status).toBe(200);
      expect(await rateOf(d)).toBe("120.00");
    });
  });
});
