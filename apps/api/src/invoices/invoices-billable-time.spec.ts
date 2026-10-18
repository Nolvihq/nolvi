import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient } from "../test-helpers/legal-fixtures";
import { addMember, seedProject, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e GET /api/invoices/billable-time (INVUI-01, D-18) — Postgres RÉEL, aucun mock.
// Prouve : filtre APPROVED + billable + non facturé, toute l'org, montant indicatif, absence de costRate,
// disparition après réclamation par un brouillon, fenêtre from/to, validation, isolation cross-org.

const CREATE_ORG = "/api/auth/organization/create";
const MINUTES = 100; // 100/60 = 1.6667 h (arrondi 4 décimales)

interface PoolEntry {
  id: string;
  date: string;
  durationMinutes: number;
  hourlyRate: string;
  amountHt: string;
  userName: string | null;
}

describe("e2e GET /api/invoices/billable-time (INVUI-01 / D-18 — real Postgres)", () => {
  let app: TestApp;
  let ownerCookie: string;
  let memberCookie: string;
  let otherCookie: string; // org B
  let orgId: string;
  let ownerUserId: string;
  let projectId: string;
  let projectRate: number;
  let clientId: string;

  async function createOrg(cookie: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, cookie, id);
    return id;
  }

  const get = (cookie: string, query: string): Promise<Response> =>
    fetch(`${app.baseUrl}/api/invoices/billable-time${query}`, { headers: { cookie } });

  async function pool(cookie: string, query: string): Promise<PoolEntry[]> {
    const res = await get(cookie, query);
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: PoolEntry[] }).items;
  }

  // Saisie créée par `authorCookie` via l'API, soumise par l'auteur, approuvée par l'owner.
  async function approvedEntry(authorCookie: string, date: string, minutes = MINUTES): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/time-entries`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: authorCookie },
      body: JSON.stringify({ projectId, date, durationMinutes: minutes, description: "Dev" }),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const submit = await fetch(`${app.baseUrl}/api/time-entries/${id}/submit`, {
      method: "PATCH",
      headers: { cookie: authorCookie },
    });
    expect(submit.status).toBe(200);
    const approve = await fetch(`${app.baseUrl}/api/time-entries/${id}/approve`, {
      method: "PATCH",
      headers: { cookie: ownerCookie },
    });
    expect(approve.status).toBe(200);
    return id;
  }

  beforeAll(async () => {
    app = await bootTestApp();
    const owner = await signup(app, "pool-owner");
    ownerCookie = owner.cookie;
    ownerUserId = owner.userId;
    orgId = await createOrg(ownerCookie, "PoolOrgA");
    projectId = await seedProject(app, ownerCookie);
    const project = await app.forOrg(orgId).project.findFirst({ where: { id: projectId } });
    projectRate = Number((project as { hourlyRate: { toString(): string } }).hourlyRate.toString());
    clientId = await createIssuableClient(app, orgId);

    const member = await signup(app, "pool-member");
    memberCookie = member.cookie;
    await addMember(app, ownerCookie, orgId, member.userId, "member");
    await setActive(app, memberCookie, orgId);

    const other = await signup(app, "pool-other");
    otherCookie = other.cookie;
    await createOrg(otherCookie, "PoolOrgB");
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("ne renvoie que APPROVED + billable + non facturé, de plusieurs membres, avec amountHt arrondi", async () => {
    const ownerEntry = await approvedEntry(ownerCookie, "2026-03-02");
    const memberEntry = await approvedEntry(memberCookie, "2026-03-03");

    // Exclusions : DRAFT, SUBMITTED, non facturable, déjà facturée.
    const draftId = await createRaw("2026-03-04", { status: "DRAFT" });
    const submittedId = await createRaw("2026-03-04", { status: "SUBMITTED" });
    const nonBillableId = await createRaw("2026-03-04", { status: "APPROVED", billable: false });
    const invoicedId = await createRaw("2026-03-04", { status: "APPROVED", invoicedAt: new Date() });

    const entries = await pool(ownerCookie, `?projectId=${projectId}`);
    const ids = entries.map((e) => e.id);
    expect(ids).toContain(ownerEntry);
    expect(ids).toContain(memberEntry);
    for (const excluded of [draftId, submittedId, nonBillableId, invoicedId]) {
      expect(ids).not.toContain(excluded);
    }

    const expected = (Math.round((MINUTES / 60) * 10000) / 10000 * projectRate).toFixed(2);
    const sample = entries.find((e) => e.id === ownerEntry);
    expect(sample?.amountHt).toBe(expected);
    expect(sample?.durationMinutes).toBe(MINUTES);
    expect(sample?.date).toBe("2026-03-02");
    expect(new Set(entries.map((e) => e.userName)).size).toBeGreaterThanOrEqual(2);
  });

  it("n'expose jamais costRate (T-6-17)", async () => {
    const res = await get(ownerCookie, `?projectId=${projectId}`);
    const raw = await res.text();
    expect(raw).not.toContain("costRate");
  });

  it("une saisie réclamée par un brouillon disparaît du pool", async () => {
    const id = await approvedEntry(ownerCookie, "2026-04-01");
    expect((await pool(ownerCookie, `?projectId=${projectId}`)).map((e) => e.id)).toContain(id);

    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ projectId, clientOrgId: clientId, timeEntryIds: [id] }),
    });
    expect(res.status).toBe(201);

    expect((await pool(ownerCookie, `?projectId=${projectId}`)).map((e) => e.id)).not.toContain(id);
  });

  it("from/to filtrent par date de saisie, bornes incluses", async () => {
    const a = await approvedEntry(ownerCookie, "2026-05-10");
    const b = await approvedEntry(ownerCookie, "2026-05-15");
    const c = await approvedEntry(ownerCookie, "2026-05-20");

    const ids = (await pool(ownerCookie, `?projectId=${projectId}&from=2026-05-10&to=2026-05-15`)).map((e) => e.id);
    expect(ids).toContain(a);
    expect(ids).toContain(b);
    expect(ids).not.toContain(c);
  });

  it("from invalide -> 400 ; projectId manquant -> 400 ; projectId non UUID -> 400", async () => {
    expect((await get(ownerCookie, `?projectId=${projectId}&from=pas-une-date`)).status).toBe(400);
    expect((await get(ownerCookie, "")).status).toBe(400);
    expect((await get(ownerCookie, "?projectId=abc")).status).toBe(400);
  });

  it("projet d'une autre org -> [] (jamais ses saisies)", async () => {
    await approvedEntry(ownerCookie, "2026-06-01");
    expect(await pool(otherCookie, `?projectId=${projectId}`)).toEqual([]);
  });

  it("D-18 : un member (non owner) lit le pool -> 200", async () => {
    const res = await get(memberCookie, `?projectId=${projectId}`);
    expect(res.status).toBe(200);
  });

  it("WR-11 : pool au-delà de la borne -> 1000 saisies et truncated=true (sinon false)", async () => {
    const small = (await (await get(ownerCookie, `?projectId=${projectId}&from=2030-01-01&to=2030-01-02`)).json()) as {
      items: unknown[];
      truncated: boolean;
    };
    expect(small.truncated).toBe(false);

    await app.basePrisma.timeEntry.createMany({
      data: Array.from({ length: 1001 }, () => ({
        orgId,
        projectId,
        userId: ownerUserId,
        date: new Date("2030-01-01T00:00:00.000Z"),
        durationMinutes: MINUTES,
        hourlyRate: String(projectRate),
        status: "APPROVED",
        billable: true,
      })) as never,
    });

    const body = (await (await get(ownerCookie, `?projectId=${projectId}&from=2030-01-01&to=2030-01-01`)).json()) as {
      items: unknown[];
      truncated: boolean;
    };
    expect(body.items).toHaveLength(1000);
    expect(body.truncated).toBe(true);
  });

  // Insertion directe (cas d'exclusion que l'API ne permet pas de fabriquer simplement).
  async function createRaw(
    date: string,
    data: { status: "DRAFT" | "SUBMITTED" | "APPROVED"; billable?: boolean; invoicedAt?: Date },
  ): Promise<string> {

    const entry = await app.basePrisma.timeEntry.create({
      data: {
        orgId,
        projectId,
        userId: ownerUserId,
        date: new Date(`${date}T00:00:00.000Z`),
        durationMinutes: MINUTES,
        hourlyRate: String(projectRate),
        ...data,
      },
    });
    return entry.id;
  }
});
