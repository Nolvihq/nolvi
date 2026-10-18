import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";

// e2e /api/invoices (INV-01/05/06/07/09/10) — Postgres RÉEL + Chromium RÉEL, AUCUN mock (MinIO stubbé
// en mémoire côté StorageService, comme les specs PDF de proposition).
//
// Prouve :
//  - INV-01 : POST /api/invoices -> 201, DRAFT, invoiceNumber null.
//  - INV-05/06 : POST :id/issue -> 200, ISSUED, invoiceNumber = /^FA-\d{4}-\d{4}$/.
//  - INV-05 (T-02-22) : PATCH/DELETE sur une facture ISSUED -> 403 (immuabilité).
//  - INV-07 : GET :id/pdf (org propriétaire) -> 200, body commence par "%PDF".
//  - T-02-20 (IDOR) : GET :id/pdf par une AUTRE org -> 404 (forOrg AVANT MinIO).
//  - INV-10 : GET /api/invoices -> la facture est listée avec overdue dérivé (dueDate passée + ISSUED).

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

// Corps de création : une ligne libre + échéance DÉJÀ passée (pour prouver overdue après émission).
const PAST_DUE = "2020-06-01T00:00:00.000Z";
const DRAFT_BODY = {
  dueDate: PAST_DUE,
  freeLines: [
    {
      sourceType: "FREE",
      description: "Prestation de conseil",
      quantity: "2",
      unitPrice: "50",
      vatRate: 0.2,
      position: 0,
    },
  ],
};

describe("e2e /api/invoices (INV-01/05/06/07/09/10 — real Postgres + Chromium)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string; // org A
  let otherCookie: string; // org B (IDOR)
  let issuableClientId: string; // client complet de l'org A (garde légale D-08)

  async function signup(label: string): Promise<{ cookie: string; userId: string }> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`,
        password: "Sup3r-Secret-Pw!",
        name: label,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const body = (await res.json()) as { user: { id: string } };
    return { cookie: cookieFrom(res), userId: body.user.id };
  }

  async function createOrgAndActivate(cookie: string, name: string): Promise<string> {
    const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}` }),
    });
    expect([200, 201]).toContain(createRes.status);
    const orgId = ((await createRes.json()) as { id: string }).id;
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId: orgId }),
    });
    return orgId;
  }

  async function createDraft(cookie: string): Promise<{ id: string; status: string; invoiceNumber: string | null }> {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: issuableClientId }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; status: string; invoiceNumber: string | null };
  }

  async function issue(cookie: string, id: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${id}/issue`, {
      method: "POST",
      headers: { cookie },
    });
  }

  // Crée un DRAFT avec une échéance FUTURE (non overdue) — pour les gardes de relance.
  async function createFutureDraft(cookie: string): Promise<{ id: string }> {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: issuableClientId, dueDate: "2035-01-01T00:00:00.000Z" }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string };
  }

  async function reminder(cookie: string, id: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${id}/reminder`, {
      method: "POST",
      headers: { cookie },
    });
  }

  beforeAll(async () => {
    app = await bootTestApp();
    const owner = await signup("inv-owner");
    ownerCookie = owner.cookie;
    const orgAId = await createOrgAndActivate(ownerCookie, "InvOrgA");
    await seedIssuableIdentity(app, orgAId);
    issuableClientId = await createIssuableClient(app, orgAId);

    const other = await signup("inv-other");
    otherCookie = other.cookie;
    await createOrgAndActivate(otherCookie, "InvOrgB");
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("INV-01 : POST /api/invoices -> 201, status DRAFT, invoiceNumber null", async () => {
    const inv = await createDraft(ownerCookie);
    expect(inv.id).toBeTruthy();
    expect(inv.status).toBe("DRAFT");
    expect(inv.invoiceNumber).toBeNull();
  });

  it("INV-05/06 : POST :id/issue -> 200, status ISSUED, invoiceNumber FA-YYYY-NNNN", async () => {
    const draft = await createDraft(ownerCookie);
    const res = await issue(ownerCookie, draft.id);
    expect(res.status).toBe(201); // @Post -> 201 par défaut
    const body = (await res.json()) as { status: string; invoiceNumber: string };
    expect(body.status).toBe("ISSUED");
    expect(body.invoiceNumber).toMatch(/^FA-\d{4}-\d{4}$/);
  });

  it("INV-05 (T-02-22) : PATCH sur une facture ISSUED -> 403", async () => {
    const draft = await createDraft(ownerCookie);
    const issued = await issue(ownerCookie, draft.id);
    expect(issued.status).toBe(201);

    const res = await fetch(`${app.baseUrl}/api/invoices/${draft.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ dueDate: "2027-01-01T00:00:00.000Z" }),
    });
    expect(res.status).toBe(403);
  });

  it("INV-05 (T-02-22) : DELETE sur une facture ISSUED -> 403", async () => {
    const draft = await createDraft(ownerCookie);
    const issued = await issue(ownerCookie, draft.id);
    expect(issued.status).toBe(201);

    const res = await fetch(`${app.baseUrl}/api/invoices/${draft.id}`, {
      method: "DELETE",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(403);
  });

  it("INV-07 : GET :id/pdf (org propriétaire) -> 200, body commence par %PDF", async () => {
    const draft = await createDraft(ownerCookie);
    const issued = await issue(ownerCookie, draft.id);
    expect(issued.status).toBe(201);

    const res = await fetch(`${app.baseUrl}/api/invoices/${draft.id}/pdf`, {
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/pdf");
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.length).toBeGreaterThan(0);
    expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
  });

  it("T-02-20 (IDOR) : GET :id/pdf par une AUTRE org -> 404", async () => {
    const draft = await createDraft(ownerCookie);
    const issued = await issue(ownerCookie, draft.id);
    expect(issued.status).toBe(201);

    // Org B tente de télécharger le PDF d'une facture d'org A -> 404 (forOrg AVANT MinIO).
    const res = await fetch(`${app.baseUrl}/api/invoices/${draft.id}/pdf`, {
      headers: { cookie: otherCookie },
    });
    expect(res.status).toBe(404);
  });

  it("INV-10 : GET /api/invoices liste la facture avec overdue dérivé (ISSUED + dueDate passée)", async () => {
    const draft = await createDraft(ownerCookie);
    const issued = await issue(ownerCookie, draft.id);
    expect(issued.status).toBe(201);

    const res = await fetch(`${app.baseUrl}/api/invoices`, { headers: { cookie: ownerCookie } });
    expect(res.status).toBe(200);
    const list = (await res.json()) as { id: string; status: string; overdue: boolean }[];
    const item = list.find((i) => i.id === draft.id);
    expect(item).toBeDefined();
    expect(item!.status).toBe("ISSUED");
    expect(item!.overdue).toBe(true);
  });

  it("INV-10 : relance sur facture ÉMISE EN RETARD -> 201, lastReminderAt + reminderCount incrémenté", async () => {
    // DRAFT_BODY porte une dueDate 2020 (passée) -> ISSUED = overdue.
    const draft = await createDraft(ownerCookie);
    const issued = await issue(ownerCookie, draft.id);
    expect(issued.status).toBe(201);

    const first = await reminder(ownerCookie, draft.id);
    expect(first.status).toBe(201);
    const body1 = (await first.json()) as { lastReminderAt: string | null; reminderCount: number };
    expect(body1.lastReminderAt).toBeTruthy();
    expect(body1.reminderCount).toBe(1);

    const second = await reminder(ownerCookie, draft.id);
    expect(second.status).toBe(201);
    const body2 = (await second.json()) as { reminderCount: number };
    expect(body2.reminderCount).toBe(2);

    // La liste surface l'état de relance (INV-10).
    const listRes = await fetch(`${app.baseUrl}/api/invoices`, { headers: { cookie: ownerCookie } });
    const list = (await listRes.json()) as { id: string; reminderCount: number; lastReminderAt: string | null }[];
    const item = list.find((i) => i.id === draft.id);
    expect(item?.reminderCount).toBe(2);
    expect(item?.lastReminderAt).toBeTruthy();
  });

  it("INV-10 : relance sur facture DRAFT -> 400", async () => {
    const draft = await createDraft(ownerCookie);
    const res = await reminder(ownerCookie, draft.id);
    expect(res.status).toBe(400);
  });

  it("INV-10 : relance sur facture ÉMISE NON échue -> 400", async () => {
    const draft = await createFutureDraft(ownerCookie);
    const issued = await issue(ownerCookie, draft.id);
    expect(issued.status).toBe(201);
    const res = await reminder(ownerCookie, draft.id);
    expect(res.status).toBe(400);
  });
});
