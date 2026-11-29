import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parisToday } from "@kessel/shared";
import { bootTestApp } from "../test-app";

// e2e /api/profitability/* (PROFIT-01..04) — Postgres RÉEL, vrai membre (addMember), AUCUN mock.
//
// Prouve :
//  - T-04-24 : owner -> 200 sur les 7 routes ; membre réel -> 403 ; anonyme -> 401.
//  - T-04-25 : PUT members/:userId d'un user hors org -> 404, aucune ligne MemberProfile créée.
//  - T-04-26 : GET projects/:id inconnu -> 404.
//  - T-04-27 : bornes du profil membre et de la fenêtre -> 400.
//  - T-04-29 : CSV text/csv + BOM UTF-8 + pièce jointe + no-store.
//  - T-04-28 : chaîne confidentialité du coût interne (snapshot -> liste membre -> export CSV).
//
// Cap --maxWorkers=3 + purge Docker après suite (MEMORY.md).

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

const BASE = "/api/profitability";
const CSV_FROM = "2026-01-01";
const CSV_TO = "2026-03-31";
const ENTRY_DATE = "2026-03-10";
const BOM = [0xef, 0xbb, 0xbf];
const DEFAULT_WINDOW_DAYS = 90;
const MS_PER_DAY = 86_400_000;
const SECRET_COST = "77.77";
const ENTRY_DESCRIPTION = "Chaine confidentialite cout interne";

type App = Awaited<ReturnType<typeof bootTestApp>>;
type Route = { name: string; method: "GET" | "PUT"; path: string; body?: unknown };

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e /api/profitability (owner-only, validation, CSV, confidentialité du coût — real Postgres)", () => {
  let app: App;
  let ownerCookie: string;
  let memberCookie: string;
  let outsiderId: string;
  let memberId: string;
  let orgId: string;
  let projectId: string;
  let routes: Route[];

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

  async function setActive(cookie: string, organizationId: string): Promise<void> {
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId }),
    });
  }

  async function seedProject(forOrgId: string): Promise<string> {
    const contact = await app.forOrg(forOrgId).contact.create({
      data: { name: "Client", email: `c-${Date.now()}@profit-e2e.test` } as never,
    });
    const deal = await app.forOrg(forOrgId).deal.create({
      data: { title: "Deal", contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await app.forOrg(forOrgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: "Proposition",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await app.forOrg(forOrgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: "Projet profit",
        budgetSnapshot: { total: "5000.00" },
        hourlyRate: "100.00",
      } as never,
    });
    return (project as { id: string }).id;
  }

  function call(path: string, cookie?: string, init?: { method?: string; body?: unknown }): Promise<Response> {
    return fetch(`${app.baseUrl}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  }

  const put = (userId: string, body: unknown) =>
    call(`${BASE}/members/${userId}`, ownerCookie, { method: "PUT", body });

  beforeAll(async () => {
    app = await bootTestApp();

    ownerCookie = (await signup("profit-owner")).cookie;
    orgId = await createOrgFor(ownerCookie, "ProfitOrg");

    const member = await signup("profit-member");
    memberCookie = member.cookie;
    memberId = member.userId;
    await app.auth.api.addMember({
      body: { userId: memberId, organizationId: orgId, role: "member" },
      headers: new Headers({ cookie: ownerCookie }),
    });
    await setActive(memberCookie, orgId);

    const outsider = await signup("profit-outsider");
    outsiderId = outsider.userId;
    await createOrgFor(outsider.cookie, "OutsiderOrg");

    projectId = await seedProject(orgId);

    routes = [
      { name: "projects", method: "GET", path: `${BASE}/projects` },
      { name: "projects/:id", method: "GET", path: `${BASE}/projects/${projectId}` },
      { name: "revenue", method: "GET", path: `${BASE}/revenue` },
      { name: "occupancy", method: "GET", path: `${BASE}/occupancy` },
      {
        name: "exports/invoices.csv",
        method: "GET",
        path: `${BASE}/exports/invoices.csv?from=${CSV_FROM}&to=${CSV_TO}`,
      },
      {
        name: "exports/time-entries.csv",
        method: "GET",
        path: `${BASE}/exports/time-entries.csv?from=${CSV_FROM}&to=${CSV_TO}`,
      },
      {
        name: "PUT members/:userId",
        method: "PUT",
        path: `${BASE}/members/${memberId}`,
        body: { weeklyCapacityHours: 35, costRate: 50 },
      },
    ];
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("RBAC (D-14 : owner seul)", () => {
    it("owner -> 200 sur les 7 routes", async () => {
      for (const r of routes) {
        const res = await call(r.path, ownerCookie, { method: r.method, body: r.body });
        expect(res.status, r.name).toBe(200);
      }
    });

    it("membre réel (role member) -> 403 sur les 7 routes", async () => {
      for (const r of routes) {
        const res = await call(r.path, memberCookie, { method: r.method, body: r.body });
        expect(res.status, r.name).toBe(403);
      }
    });

    it("anonyme -> 401 sur les 7 routes", async () => {
      for (const r of routes) {
        const res = await call(r.path, undefined, { method: r.method, body: r.body });
        expect(res.status, r.name).toBe(401);
      }
    });
  });

  describe("ressources introuvables (IDOR)", () => {
    it("GET projects/:id inconnu -> 404", async () => {
      const res = await call(`${BASE}/projects/00000000-0000-4000-8000-000000000000`, ownerCookie);
      expect(res.status).toBe(404);
    });

    it("PUT members/{user d'une autre org} -> 404 et aucune ligne MemberProfile créée", async () => {
      const res = await put(outsiderId, { weeklyCapacityHours: 35, costRate: 10 });
      expect(res.status).toBe(404);
      const count = await app.basePrisma.memberProfile.count({ where: { userId: outsiderId } });
      expect(count).toBe(0);
    });
  });

  describe("PUT members/:userId — bornes et upsert", () => {
    it.each([
      ["capacité 0", { weeklyCapacityHours: 0, costRate: 10 }],
      ["capacité 81", { weeklyCapacityHours: 81, costRate: 10 }],
      ["capacité 12.345", { weeklyCapacityHours: 12.345, costRate: 10 }],
      ["costRate -1", { weeklyCapacityHours: 35, costRate: -1 }],
      ["costRate > 10000", { weeklyCapacityHours: 35, costRate: 10001 }],
      ["costRate absent", { weeklyCapacityHours: 35 }],
    ])("%s -> 400", async (_label, body) => {
      const res = await put(memberId, body);
      expect(res.status).toBe(400);
    });

    it("upsert puis mise à jour avec costRate null -> même ligne, coût effacé", async () => {
      const created = await put(memberId, { weeklyCapacityHours: 28, costRate: 45.5 });
      expect(created.status).toBe(200);
      expect(await created.json()).toEqual({
        userId: memberId,
        weeklyCapacityHours: "28",
        costRate: "45.5",
      });

      const cleared = await put(memberId, { weeklyCapacityHours: 30, costRate: null });
      expect(cleared.status).toBe(200);
      expect(((await cleared.json()) as { costRate: string | null }).costRate).toBeNull();

      const rows = await app.basePrisma.memberProfile.findMany({ where: { orgId, userId: memberId } });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.costRate).toBeNull();
      expect(rows[0]!.weeklyCapacityHours.toString()).toBe("30");
    });
  });

  describe("fenêtre (D-17)", () => {
    it.each([
      ["plus de 12 mois", "from=2026-01-01&to=2027-01-01"],
      ["inversée", "from=2026-03-01&to=2026-02-01"],
      ["demi-spécifiée", "from=2026-01-01"],
      ["mois invalide", "from=2026-13-01&to=2026-12-31"],
      ["format invalide", "from=01-01-2026&to=31-03-2026"],
    ])("%s -> 400", async (_label, qs) => {
      const res = await call(`${BASE}/revenue?${qs}`, ownerCookie);
      expect(res.status).toBe(400);
    });

    it("sans paramètres -> 90 derniers jours jusqu'à aujourd'hui (Paris)", async () => {
      const res = await call(`${BASE}/revenue`, ownerCookie);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { from: string; to: string; points: { month: string }[] };
      expect(body.to).toBe(parisToday(new Date()));
      const span = (Date.parse(body.to) - Date.parse(body.from)) / MS_PER_DAY + 1;
      expect(span).toBe(DEFAULT_WINDOW_DAYS);
      expect(body.points.length).toBeGreaterThanOrEqual(3);
      expect(body.points[0]!.month).toBe(body.from.slice(0, 7));
    });
  });

  describe("exports CSV (D-15)", () => {
    it.each([
      ["invoices.csv", "factures"],
      ["time-entries.csv", "temps"],
    ])("%s : en-têtes de transport et BOM UTF-8", async (file, prefix) => {
      const res = await call(`${BASE}/exports/${file}?from=${CSV_FROM}&to=${CSV_TO}`, ownerCookie);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^text\/csv;\s*charset=utf-8/i);
      expect(res.headers.get("content-disposition")).toBe(
        `attachment; filename="${prefix}_${CSV_FROM}_${CSV_TO}.csv"`,
      );
      expect(res.headers.get("cache-control")).toBe("no-store");
      const bytes = Buffer.from(await res.arrayBuffer());
      expect([...bytes.subarray(0, 3)]).toEqual(BOM);
    });
  });

  describe("confidentialité du coût interne (T-04-28)", () => {
    it("coût figé sur la saisie, absent de la liste membre et de l'export CSV, visible en occupation owner", async () => {
      const set = await put(memberId, { weeklyCapacityHours: 35, costRate: Number(SECRET_COST) });
      expect(set.status).toBe(200);

      const created = await call("/api/time-entries", memberCookie, {
        method: "POST",
        body: { projectId, date: ENTRY_DATE, durationMinutes: 90, description: ENTRY_DESCRIPTION },
      });
      expect(created.status).toBe(201);

      const stored = await app.basePrisma.timeEntry.findFirst({
        where: { orgId, userId: memberId, description: ENTRY_DESCRIPTION },
      });
      expect(stored?.costRate?.toString()).toBe(SECRET_COST);

      const list = await call("/api/time-entries", memberCookie);
      expect(list.status).toBe(200);
      const entries = (await list.json()) as Record<string, unknown>[];
      expect(entries.length).toBeGreaterThanOrEqual(1);
      for (const entry of entries) {
        expect("costRate" in entry).toBe(false);
      }

      const csv = await call(`${BASE}/exports/time-entries.csv?from=${CSV_FROM}&to=${CSV_TO}`, ownerCookie);
      expect(csv.status).toBe(200);
      const text = Buffer.from(await csv.arrayBuffer()).toString("utf8");
      // L'export contient bien la saisie (sinon l'absence du coût serait vide de sens) : 90 min = 1,50 h.
      expect(text).toContain("10/03/2026;profit-member;Projet profit;;1,50;");
      expect(text).not.toContain("77,77");
      expect(text).not.toContain(SECRET_COST);

      const occ = await call(`${BASE}/occupancy`, ownerCookie);
      const body = (await occ.json()) as { members: { userId: string; costRate: string | null }[] };
      expect(body.members.find((m) => m.userId === memberId)?.costRate).toBe(SECRET_COST);
    });
  });

  // D-15 : enregistrer le coût d'un membre rattrape ses saisies à costRate null (jamais un coût figé).
  describe("D-15 — rattrapage du coût", () => {
    const CATCH_UP_COST = 45;
    const CATCH_UP_COST_STORED = "45";
    const FROZEN_COST = "30";
    const OLD_DATE = new Date("2025-06-10"); // hors fenêtre des exports CSV

    let catchUpMemberId: string;
    let otherMemberId: string;

    async function enrollMember(label: string): Promise<string> {
      const m = await signup(label);
      await app.auth.api.addMember({
        body: { userId: m.userId, organizationId: orgId, role: "member" },
        headers: new Headers({ cookie: ownerCookie }),
      });
      return m.userId;
    }

    async function seedEntry(userId: string, costRate: string | null, extra: Record<string, unknown> = {}): Promise<string> {
      const e = await app.basePrisma.timeEntry.create({
        data: {
          orgId,
          projectId,
          userId,
          date: OLD_DATE,
          durationMinutes: 60,
          description: "D-15",
          hourlyRate: "100.00",
          costRate,
          status: "APPROVED",
          ...extra,
        } as never,
      });
      return e.id;
    }

    async function costOf(entryId: string): Promise<string | null> {
      const e = await app.basePrisma.timeEntry.findUniqueOrThrow({ where: { id: entryId } });
      return e.costRate === null ? null : e.costRate.toString();
    }

    beforeAll(async () => {
      catchUpMemberId = await enrollMember("d15-member");
      otherMemberId = await enrollMember("d15-other");
    });

    it("PUT coût : les saisies à costRate null reçoivent le coût, une saisie figée ne change pas, un autre membre non plus", async () => {
      const nullA = await seedEntry(catchUpMemberId, null);
      const nullB = await seedEntry(catchUpMemberId, null);
      const frozen = await seedEntry(catchUpMemberId, FROZEN_COST);
      const others = await seedEntry(otherMemberId, null);

      const res = await put(catchUpMemberId, { weeklyCapacityHours: 35, costRate: CATCH_UP_COST });
      expect(res.status).toBe(200);

      expect(await costOf(nullA)).toBe(CATCH_UP_COST_STORED);
      expect(await costOf(nullB)).toBe(CATCH_UP_COST_STORED);
      expect(await costOf(frozen)).toBe(FROZEN_COST);
      expect(await costOf(others)).toBeNull();
    });

    it("PUT costRate null (effacement) : aucune saisie modifiée", async () => {
      const nullEntry = await seedEntry(otherMemberId, null);
      const frozen = await seedEntry(otherMemberId, FROZEN_COST);

      const res = await put(otherMemberId, { weeklyCapacityHours: 35, costRate: null });
      expect(res.status).toBe(200);

      expect(await costOf(nullEntry)).toBeNull();
      expect(await costOf(frozen)).toBe(FROZEN_COST);
    });

    it("saisie déjà facturée à costRate null : reçoit le coût, la facture liée reste inchangée", async () => {
      const invoice = await app.basePrisma.invoice.create({
        data: { orgId, projectId, docType: "INVOICE", series: "FA", status: "DRAFT", htTotal: "100.00", ttcTotal: "120.00" } as never,
      });
      const billed = await seedEntry(otherMemberId, null, { invoicedAt: new Date(), invoiceId: invoice.id });
      const before = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { lines: true } });

      const res = await put(otherMemberId, { weeklyCapacityHours: 35, costRate: CATCH_UP_COST });
      expect(res.status).toBe(200);

      expect(await costOf(billed)).toBe(CATCH_UP_COST_STORED);
      const after = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { lines: true } });
      expect(after).toEqual(before);
    });

    it("le coût ne fuit dans aucun DTO membre ni dans l'export CSV après rattrapage", async () => {
      await seedEntry(catchUpMemberId, null, { date: new Date(ENTRY_DATE) });
      const res = await put(catchUpMemberId, { weeklyCapacityHours: 35, costRate: 66.66 });
      expect(res.status).toBe(200);

      const list = await call("/api/time-entries", ownerCookie);
      for (const entry of (await list.json()) as Record<string, unknown>[]) {
        expect("costRate" in entry).toBe(false);
      }
      const csv = await call(`${BASE}/exports/time-entries.csv?from=${CSV_FROM}&to=${CSV_TO}`, ownerCookie);
      const text = Buffer.from(await csv.arrayBuffer()).toString("utf8");
      expect(text).not.toContain("66,66");
      expect(text).not.toContain("66.66");
    });
  });
});
