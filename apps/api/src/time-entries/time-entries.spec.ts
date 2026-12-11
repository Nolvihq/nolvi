import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { contentHashOf } from "../test-helpers/public-proposal";

// e2e TIME-ENTRIES workflow (TIME-01/08) + SIREN ClientOrg (FX-04) — Postgres RÉEL, AUCUN mock.
//
// Prouve :
//  - TIME-01 : POST /api/time-entries -> 201, status DRAFT, hourlyRate = snapshot Project.hourlyRate.
//  - TIME-08 : PATCH :id/submit (auteur) -> 200 SUBMITTED ; PATCH :id/approve (owner) -> 200 APPROVED.
//  - T-01-08 (HIGH) : PATCH :id/approve par un membre NON-owner -> 403 (escalade bloquée, check owner explicite).
//  - T-01-09 : transition illégale DRAFT->APPROVED -> 400 (ALLOWED_TRANSITIONS, APPROVED terminal).
//  - FX-04 : PATCH /api/client-orgs/:id { siren } valide (Luhn) -> 200 + persistance ; invalide -> 400.

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

const DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }],
};

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e /api/time-entries (workflow approbation TIME-08 + SIREN FX-04 — real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let memberCookie: string;
  let orgId: string;
  let projectId: string;
  let projectHourlyRate: string;

  async function signup(label: string): Promise<{ cookie: string; userId: string }> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`,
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

  // Seed un projet réel : contact -> deal -> proposition + ligne -> send -> sign -> project (via DB).
  async function seedProject(cookie: string): Promise<string> {
    const cRes = await fetch(`${app.baseUrl}/api/contacts`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "Client",
        email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test`,
      }),
    });
    expect(cRes.status).toBe(201);
    const contact = (await cRes.json()) as { id: string };

    const dRes = await fetch(`${app.baseUrl}/api/deals`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ title: "Deal time", contactId: contact.id, status: "LEAD" }),
    });
    expect(dRes.status).toBe(201);
    const deal = (await dRes.json()) as { id: string };

    const pRes = await fetch(`${app.baseUrl}/api/proposals`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ dealId: deal.id, title: "Prop time", bodyJson: DOC }),
    });
    expect(pRes.status).toBe(201);
    const proposal = (await pRes.json()) as { id: string };

    await fetch(`${app.baseUrl}/api/proposals/${proposal.id}/lines`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ description: "Item", quantity: 1, unitPrice: 100, position: 0 }),
    });

    const sendRes = await fetch(`${app.baseUrl}/api/proposals/${proposal.id}/send`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
    });
    expect([200, 201]).toContain(sendRes.status);
    const { token } = (await sendRes.json()) as { token: string };

    await fetch(`${app.baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Bob", signerEmail: "bob@client.test", consent: true, contentHash: await contentHashOf(app.baseUrl, token) }),
    });

    const project = await app.basePrisma.project.findFirst({ where: { proposalId: proposal.id } });
    expect(project).not.toBeNull();
    return project!.id;
  }

  // Crée une saisie DRAFT via l'API et retourne son id.
  async function createEntry(): Promise<{ id: string; status: string; hourlyRate: string }> {
    const res = await fetch(`${app.baseUrl}/api/time-entries`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        projectId,
        date: "2026-07-02",
        durationMinutes: 120,
        description: "Dev feature X",
      }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; status: string; hourlyRate: string };
  }

  beforeAll(async () => {
    app = await bootTestApp();

    // Owner : signup + crée l'org + active + seed un projet réel.
    const owner = await signup("time-owner");
    ownerCookie = owner.cookie;
    const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ name: "TimeOrg", slug: `time-org-${Date.now()}` }),
    });
    expect([200, 201]).toContain(createRes.status);
    orgId = ((await createRes.json()) as { id: string }).id;
    await setActive(ownerCookie, orgId);
    projectId = await seedProject(ownerCookie);

    const project = await app.forOrg(orgId).project.findFirst({ where: { id: projectId } });
    projectHourlyRate = (project as { hourlyRate: { toString(): string } }).hourlyRate.toString();

    // Member NON-owner de la MÊME org : signup + addMember(role:"member") + active org.
    const member = await signup("time-member");
    memberCookie = member.cookie;
    await app.auth.api.addMember({
      body: { userId: member.userId, organizationId: orgId, role: "member" },
      headers: new Headers({ cookie: ownerCookie }),
    });
    await setActive(memberCookie, orgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("TIME-01 : POST /api/time-entries -> 201, DRAFT, hourlyRate = snapshot Project.hourlyRate", async () => {
    const entry = await createEntry();
    expect(entry.id).toBeTruthy();
    expect(entry.status).toBe("DRAFT");
    expect(entry.hourlyRate).toBe(projectHourlyRate);
  });

  // WR-09 : date stricte YYYY-MM-DD (une ISO avec heure/fuseau décalerait le jour via @db.Date).
  async function postDate(date: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/time-entries`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ projectId, date, durationMinutes: 30 }),
    });
  }

  async function patchDate(id: string, date: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/time-entries/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ date }),
    });
  }

  it("WR-09 : POST date ISO complète -> 400", async () => {
    expect((await postDate("2026-10-18T23:30:00-05:00")).status).toBe(400);
  });

  it("WR-09 : POST date calendaire impossible (2026-02-30) -> 400", async () => {
    expect((await postDate("2026-02-30")).status).toBe(400);
  });

  it("WR-09 : POST date YYYY-MM-DD valide -> 201 et date relue inchangée", async () => {
    const res = await postDate("2026-07-02");
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = await app.forOrg(orgId).timeEntry.findFirst({ where: { id } });
    expect((row as { date: Date }).date.toISOString().startsWith("2026-07-02")).toBe(true);
  });

  it("WR-09 : PATCH date ISO complète -> 400", async () => {
    const entry = await createEntry();
    expect((await patchDate(entry.id, "2026-10-18T23:30:00-05:00")).status).toBe(400);
  });

  it("WR-09 : PATCH date YYYY-MM-DD valide -> 200", async () => {
    const entry = await createEntry();
    expect((await patchDate(entry.id, "2026-07-03")).status).toBe(200);
  });

  it("TIME-08 : PATCH :id/submit (auteur) -> 200, status SUBMITTED", async () => {
    const entry = await createEntry();
    const res = await fetch(`${app.baseUrl}/api/time-entries/${entry.id}/submit`, {
      method: "PATCH",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("SUBMITTED");
  });

  it("T-01-08 (HIGH) : PATCH :id/approve par un membre NON-owner -> 403 (escalade bloquée)", async () => {
    const entry = await createEntry();
    // L'auteur (owner) soumet.
    const submitRes = await fetch(`${app.baseUrl}/api/time-entries/${entry.id}/submit`, {
      method: "PATCH",
      headers: { cookie: ownerCookie },
    });
    expect(submitRes.status).toBe(200);

    // Un membre NON-owner tente d'approuver -> 403 (check owner explicite, PAS RolesGuard).
    const res = await fetch(`${app.baseUrl}/api/time-entries/${entry.id}/approve`, {
      method: "PATCH",
      headers: { cookie: memberCookie },
    });
    expect(res.status).toBe(403);

    // L'entrée ne DOIT PAS avoir été approuvée (aucune fuite d'état).
    const row = await app.forOrg(orgId).timeEntry.findFirst({ where: { id: entry.id } });
    expect((row as { status: string }).status).toBe("SUBMITTED");
  });

  it("TIME-08 : PATCH :id/approve par l'owner -> 200, status APPROVED, approvedById renseigné", async () => {
    const entry = await createEntry();
    await fetch(`${app.baseUrl}/api/time-entries/${entry.id}/submit`, {
      method: "PATCH",
      headers: { cookie: ownerCookie },
    });
    const res = await fetch(`${app.baseUrl}/api/time-entries/${entry.id}/approve`, {
      method: "PATCH",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; approvedById: string | null };
    expect(body.status).toBe("APPROVED");
    expect(body.approvedById).toBeTruthy();
  });

  it("T-01-09 : transition illégale DRAFT->APPROVED -> 400 (ALLOWED_TRANSITIONS)", async () => {
    const entry = await createEntry(); // reste DRAFT (jamais soumise)
    const res = await fetch(`${app.baseUrl}/api/time-entries/${entry.id}/approve`, {
      method: "PATCH",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(400);
  });

  it("TIME-08 : PATCH :id/reject sur SUBMITTED par owner -> 200, status REJECTED", async () => {
    const entry = await createEntry();
    await fetch(`${app.baseUrl}/api/time-entries/${entry.id}/submit`, {
      method: "PATCH",
      headers: { cookie: ownerCookie },
    });
    const res = await fetch(`${app.baseUrl}/api/time-entries/${entry.id}/reject`, {
      method: "PATCH",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("REJECTED");
  });

  // D-18 : GET /api/time-entries/aggregate?projectId= (TIME-06, fiche projet Phase 7).
  async function getAggregate(cookie: string, query = ""): Promise<Response> {
    return fetch(`${app.baseUrl}/api/time-entries/aggregate${query}`, { headers: { cookie } });
  }

  it("D-18 : aggregate?projectId=<P> -> 200, un seul agrégat du projet, valeurs string", async () => {
    await createEntry();
    const res = await getAggregate(ownerCookie, `?projectId=${projectId}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{
      projectId: string;
      billableMinutes: number;
      billableCost: string;
      nonBillableCost: string;
    }>;
    expect(body).toHaveLength(1);
    expect(body[0].projectId).toBe(projectId);
    expect(body[0].billableMinutes).toBeGreaterThan(0);
    expect(typeof body[0].billableCost).toBe("string");
    expect(typeof body[0].nonBillableCost).toBe("string");
  });

  it("D-18 : aggregate?projectId=<P> accessible à un member (D-03, lecture ouverte)", async () => {
    const res = await getAggregate(memberCookie, `?projectId=${projectId}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as unknown[]).length).toBe(1);
  });

  it("D-18 : aggregate sans projectId -> tableau de tous les projets (inchangé)", async () => {
    const res = await getAggregate(ownerCookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ projectId: string }>;
    expect(body.some((a) => a.projectId === projectId)).toBe(true);
  });

  it("D-18 : aggregate?projectId=<UUID sans saisie> -> []", async () => {
    const res = await getAggregate(ownerCookie, "?projectId=00000000-0000-4000-8000-000000000000");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it("D-18 / T-07-30 : aggregate?projectId=<projet d'une autre org> -> [] (pas d'oracle cross-org)", async () => {
    const other = await signup("time-other-owner");
    const orgRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: other.cookie },
      body: JSON.stringify({ name: "OtherOrg", slug: `other-org-${Date.now()}` }),
    });
    expect([200, 201]).toContain(orgRes.status);
    const otherOrgId = ((await orgRes.json()) as { id: string }).id;
    await setActive(other.cookie, otherOrgId);
    const otherProjectId = await seedProject(other.cookie);
    const entryRes = await fetch(`${app.baseUrl}/api/time-entries`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: other.cookie },
      body: JSON.stringify({ projectId: otherProjectId, date: "2026-07-02", durationMinutes: 60 }),
    });
    expect(entryRes.status).toBe(201);

    // Anti faux-vert : l'autre org voit bien son propre agrégat.
    const own = await getAggregate(other.cookie, `?projectId=${otherProjectId}`);
    expect(((await own.json()) as unknown[]).length).toBe(1);

    const res = await getAggregate(ownerCookie, `?projectId=${otherProjectId}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it("D-18 : aggregate?projectId=abc (non UUID) -> 400", async () => {
    const res = await getAggregate(ownerCookie, "?projectId=abc");
    expect(res.status).toBe(400);
  });

  it("FX-04 : PATCH /api/client-orgs/:id { siren valide } -> 200 + SIREN persisté", async () => {
    const createRes = await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ name: "Client SIREN" }),
    });
    expect(createRes.status).toBe(201);
    const clientOrg = (await createRes.json()) as { id: string };

    const res = await fetch(`${app.baseUrl}/api/client-orgs/${clientOrg.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ siren: "552100554" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { siren: string | null };
    expect(body.siren).toBe("552100554");
  });

  it("FX-04 : PATCH /api/client-orgs/:id { siren Luhn invalide } -> 400", async () => {
    const createRes = await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ name: "Client SIREN KO" }),
    });
    expect(createRes.status).toBe(201);
    const clientOrg = (await createRes.json()) as { id: string };

    const res = await fetch(`${app.baseUrl}/api/client-orgs/${clientOrg.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ siren: "123456789" }),
    });
    expect(res.status).toBe(400);
  });
});
