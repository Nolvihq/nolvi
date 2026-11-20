import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// Test d'INTÉGRATION de l'occupation d'équipe (PROFIT-03, D-12/D-13) — Postgres RÉEL + vraies tables
// Better Auth (member/user), AUCUN mock. Prouve :
//   - tous les membres listés (même sans saisie ni profil), triés par nom, avec nom + email ;
//   - capacité par défaut 35 h sans profil, proratisation jours/7, taux facturable et total exacts ;
//   - REJECTED exclu, saisies hors fenêtre ignorées ;
//   - ISOLATION : même userId dans deux orgs, membre d'une autre org, ancien membre (Pitfall 11).
// Cap --maxWorkers=3 + purge Docker après suite (MEMORY.md).

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

const WINDOW = { from: "2026-01-01", to: "2026-03-31" }; // 90 jours -> 450 h de capacité à 35 h/sem
const FORMER_USER = "user-former-member";

type App = Awaited<ReturnType<typeof bootTestApp>>;
type ServiceCtor = typeof import("./occupancy-read.service").OccupancyReadService;

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function signup(baseUrl: string, label: string): Promise<{ cookie: string; userId: string }> {
  const res = await fetch(`${baseUrl}${SIGNUP}`, {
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

async function createOrg(baseUrl: string, cookie: string, name: string): Promise<string> {
  const res = await fetch(`${baseUrl}${CREATE_ORG}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name, slug: `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
  });
  expect([200, 201]).toContain(res.status);
  const org = (await res.json()) as { id: string };
  await fetch(`${baseUrl}${SET_ACTIVE}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ organizationId: org.id }),
  });
  return org.id;
}

describe("OccupancyReadService: occupation facturable et totale par membre (real Postgres)", () => {
  let app: App;
  let service: InstanceType<ServiceCtor>;

  let orgA: string;
  let orgB: string;
  let owner: { userId: string; cookie: string };
  let memberM: { userId: string };
  let memberV: { userId: string };
  let ownerB: { userId: string; cookie: string };
  let userZ: { userId: string };
  let slug = 0;

  async function seedProject(orgId: string): Promise<string> {
    const n = ++slug;
    const contact = await app.forOrg(orgId).contact.create({
      data: { name: `Client ${n}`, email: `c-${n}@occ.test` } as never,
    });
    const deal = await app.forOrg(orgId).deal.create({
      data: { title: `Deal ${n}`, contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await app.forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: `Proposition ${n}`,
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await app.forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: `Project ${n}`,
        budgetSnapshot: { total: "1000.00" },
        hourlyRate: "100.00",
      } as never,
    });
    return (project as { id: string }).id;
  }

  async function addEntry(
    orgId: string,
    projectId: string,
    userId: string,
    o: { minutes: number; billable: boolean; status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED"; date?: string },
  ): Promise<void> {
    await app.basePrisma.timeEntry.create({
      data: {
        orgId,
        projectId,
        userId,
        date: new Date(o.date ?? "2026-02-10"),
        durationMinutes: o.minutes,
        description: "seed",
        billable: o.billable,
        hourlyRate: "100.00",
        status: o.status,
      },
    });
  }

  beforeAll(async () => {
    app = await bootTestApp();
    const { OccupancyReadService } = await import("./occupancy-read.service");
    service = new OccupancyReadService();

    owner = await signup(app.baseUrl, "occ-owner");
    orgA = await createOrg(app.baseUrl, owner.cookie, "OccOrgA");
    const m = await signup(app.baseUrl, "occ-member");
    const v = await signup(app.baseUrl, "occ-admin");
    memberM = m;
    memberV = v;
    for (const [u, role] of [
      [m, "member"],
      [v, "admin"],
    ] as const) {
      await app.auth.api.addMember({
        body: { userId: u.userId, organizationId: orgA, role },
        headers: new Headers({ cookie: owner.cookie }),
      });
    }

    // Org B : autre owner ; l'owner de A y est aussi membre (même userId dans deux orgs) ; Z n'est que dans B.
    ownerB = await signup(app.baseUrl, "occ-ownerB");
    orgB = await createOrg(app.baseUrl, ownerB.cookie, "OccOrgB");
    userZ = await signup(app.baseUrl, "occ-zed");
    for (const u of [owner, userZ]) {
      await app.auth.api.addMember({
        body: { userId: u.userId, organizationId: orgB, role: "member" },
        headers: new Headers({ cookie: ownerB.cookie }),
      });
    }

    await app.forOrg(orgA).memberProfile.create({
      data: { userId: owner.userId, weeklyCapacityHours: "35.00", costRate: "60.00" } as never,
    });
    await app.forOrg(orgA).memberProfile.create({
      data: { userId: memberV.userId, weeklyCapacityHours: "20.00" } as never,
    });

    const projectA = await seedProject(orgA);
    const projectB = await seedProject(orgB);

    // Owner : 6000 facturables (statuts mixtes) + 3000 non facturables + 600 REJECTED.
    await addEntry(orgA, projectA, owner.userId, { minutes: 3000, billable: true, status: "APPROVED" });
    await addEntry(orgA, projectA, owner.userId, { minutes: 3000, billable: true, status: "DRAFT" });
    await addEntry(orgA, projectA, owner.userId, { minutes: 1000, billable: false, status: "APPROVED" });
    await addEntry(orgA, projectA, owner.userId, { minutes: 1000, billable: false, status: "DRAFT" });
    await addEntry(orgA, projectA, owner.userId, { minutes: 1000, billable: false, status: "SUBMITTED" });
    await addEntry(orgA, projectA, owner.userId, { minutes: 600, billable: true, status: "REJECTED" });

    // V : saisies hors fenêtre uniquement (bornes exclues d'un jour).
    await addEntry(orgA, projectA, memberV.userId, { minutes: 480, billable: true, status: "APPROVED", date: "2025-12-31" });
    await addEntry(orgA, projectA, memberV.userId, { minutes: 480, billable: true, status: "APPROVED", date: "2026-04-01" });

    // Ancien membre de A : saisies sans ligne "member" (Pitfall 11).
    await addEntry(orgA, projectA, FORMER_USER, { minutes: 500, billable: true, status: "APPROVED" });

    // Org B : le MÊME userId que l'owner de A y a du temps ; Z aussi.
    await addEntry(orgB, projectB, owner.userId, { minutes: 1200, billable: true, status: "APPROVED" });
    await addEntry(orgB, projectB, userZ.userId, { minutes: 300, billable: false, status: "APPROVED" });
  }, 180_000);

  afterAll(async () => {
    await app?.stop();
  });

  it("owner : minutes facturables/totales, REJECTED exclu, taux sur 450 h de capacité", async () => {
    const { members } = await service.getOccupancy(orgA, WINDOW);
    const o = members.find((x) => x.userId === owner.userId);
    expect(o).toMatchObject({
      name: "occ-owner",
      weeklyCapacityHours: "35.00",
      isDefaultCapacity: false,
      costRate: "60.00",
      billableMinutes: 6000,
      totalMinutes: 9000,
      capacityHours: "450.00",
      billableRatePct: "22.2",
      totalRatePct: "33.3",
    });
    expect(o?.email).toContain("occ-owner");
  });

  it("membre sans profil ni saisie : listé, capacité par défaut 35, coût null, taux 0.0", async () => {
    const { members } = await service.getOccupancy(orgA, WINDOW);
    const mm = members.find((x) => x.userId === memberM.userId);
    expect(mm).toMatchObject({
      weeklyCapacityHours: "35",
      isDefaultCapacity: true,
      costRate: null,
      billableMinutes: 0,
      totalMinutes: 0,
      capacityHours: "450.00",
      billableRatePct: "0.0",
      totalRatePct: "0.0",
    });
  });

  it("profil 20 h/sem sans coût, saisies hors fenêtre : 0 minute, capacité proratisée 257.14 h", async () => {
    const { members } = await service.getOccupancy(orgA, WINDOW);
    const v = members.find((x) => x.userId === memberV.userId);
    expect(v).toMatchObject({
      weeklyCapacityHours: "20.00",
      isDefaultCapacity: false,
      costRate: null,
      billableMinutes: 0,
      totalMinutes: 0,
      capacityHours: "257.14",
    });
  });

  it("tous les rôles listés, triés par nom ; ancien membre et membre d'une autre org absents", async () => {
    const { members } = await service.getOccupancy(orgA, WINDOW);
    expect(members.map((x) => x.name)).toEqual(["occ-admin", "occ-member", "occ-owner"]);
    expect(members.some((x) => x.userId === FORMER_USER)).toBe(false);
    expect(members.some((x) => x.userId === userZ.userId)).toBe(false);
    expect(members.some((x) => x.userId === ownerB.userId)).toBe(false);
  });

  it("ISOLATION : le même userId dans deux orgs ne mélange pas les saisies", async () => {
    const a = await service.getOccupancy(orgA, WINDOW);
    expect(a.members.find((x) => x.userId === owner.userId)?.totalMinutes).toBe(9000); // pas 9000 + 1200

    const b = await service.getOccupancy(orgB, WINDOW);
    expect(b.members.map((x) => x.name)).toEqual(["occ-owner", "occ-ownerB", "occ-zed"]);
    const bOwner = b.members.find((x) => x.userId === owner.userId);
    expect(bOwner).toMatchObject({
      billableMinutes: 1200,
      totalMinutes: 1200,
      isDefaultCapacity: true, // profil de A non lu depuis B
      costRate: null,
    });
    expect(b.members.find((x) => x.userId === userZ.userId)).toMatchObject({ billableMinutes: 0, totalMinutes: 300 });
  });

  it("organisation sans membre -> liste vide", async () => {
    const dto = await service.getOccupancy("org-occupancy-none", WINDOW);
    expect(dto).toEqual({ from: WINDOW.from, to: WINDOW.to, members: [] });
  });
});
