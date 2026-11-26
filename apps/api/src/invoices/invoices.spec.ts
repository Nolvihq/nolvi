import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { seedProject } from "../test-helpers/time-fixtures";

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
  let orgAId: string; // id de l'org A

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
    orgAId = await createOrgAndActivate(ownerCookie, "InvOrgA");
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

  // I18N-01 : la garde d'immuabilité vient de @kessel/invoicing (clé domain.invoicing.immutable), traduite par le filtre de l'API.
  describe("refus d'immuabilité traduit (I18N-01)", () => {
    async function patchIssued(headers: Record<string, string>): Promise<Response> {
      const draft = await createDraft(ownerCookie);
      expect((await issue(ownerCookie, draft.id)).status).toBe(201);
      return fetch(`${app.baseUrl}/api/invoices/${draft.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie, ...headers },
        body: JSON.stringify({ dueDate: "2027-01-01T00:00:00.000Z" }),
      });
    }

    it("Accept-Language en : message anglais, même statut 403, sans clé dans le corps", async () => {
      const res = await patchIssued({ "accept-language": "en" });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        statusCode: 403,
        error: "Forbidden",
        message: "Issued invoice: it can no longer be changed.",
      });
    });

    it("sans langue : message français inchangé, même statut 403", async () => {
      const res = await patchIssued({});
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ statusCode: 403, error: "Forbidden", message: "Facture émise : immuable." });
    });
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

  // === Read models INVUI-01/03 : liste enrichie, filtre projet, détail ===

  const getJson = async <T>(cookie: string, path: string): Promise<{ status: number; body: T }> => {
    const res = await fetch(`${app.baseUrl}${path}`, { headers: { cookie } });
    return { status: res.status, body: (await res.json()) as T };
  };

  async function createProjectDraft(projectId: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ ...DRAFT_BODY, projectId, clientOrgId: issuableClientId }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function creditNoteOf(id: string): Promise<{ id: string; invoiceNumber: string }> {
    const res = await fetch(`${app.baseUrl}/api/invoices/${id}/credit-note`, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; invoiceNumber: string };
  }

  interface ListItem {
    id: string;
    clientName: string | null;
    projectId: string | null;
    projectTitle: string | null;
    correctedInvoiceId: string | null;
    hasCreditNote: boolean;
  }

  interface Detail {
    lines: unknown[];
    clientName: string | null;
    projectTitle: string | null;
    correctedInvoiceNumber: string | null;
    creditNoteId: string | null;
    creditNoteNumber: string | null;
  }

  it("INVUI-01 : liste enrichie (clientName, projectTitle) ; hasCreditNote false puis true après avoir", async () => {
    const projectId = await seedProject(app, ownerCookie);
    const id = await createProjectDraft(projectId);

    const before = (await getJson<ListItem[]>(ownerCookie, "/api/invoices")).body.find((i) => i.id === id);
    expect(before?.clientName).toBe("Client Factur");
    expect(before?.projectId).toBe(projectId);
    expect(before?.projectTitle).toBeTruthy();
    expect(before?.hasCreditNote).toBe(false);

    expect((await issue(ownerCookie, id)).status).toBe(201);
    const creditNote = await creditNoteOf(id);

    const list = (await getJson<ListItem[]>(ownerCookie, "/api/invoices")).body;
    expect(list.find((i) => i.id === id)?.hasCreditNote).toBe(true);
    expect(list.find((i) => i.id === creditNote.id)?.correctedInvoiceId).toBe(id);
  });

  it("INVUI-01 : ?projectId= ne renvoie que les factures du projet ; non UUID -> 400", async () => {
    const projectId = await seedProject(app, ownerCookie);
    const id = await createProjectDraft(projectId);
    await createDraft(ownerCookie); // facture sans projet

    const filtered = (await getJson<ListItem[]>(ownerCookie, `/api/invoices?projectId=${projectId}`)).body;
    expect(filtered.map((i) => i.id)).toEqual([id]);

    const bad = await fetch(`${app.baseUrl}/api/invoices?projectId=pas-un-uuid`, { headers: { cookie: ownerCookie } });
    expect(bad.status).toBe(400);
  });

  it("T-6-16 : un clientOrgId d'une autre org ne fuite pas le nom du client (clientName null)", async () => {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: otherCookie },
      body: JSON.stringify(DRAFT_BODY),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    // Insertion forgée hors API : le client de l'org A est rattaché à une facture de l'org B.
    await app.basePrisma.invoice.update({ where: { id }, data: { clientOrgId: issuableClientId } });

    const item = (await getJson<ListItem[]>(otherCookie, "/api/invoices")).body.find((i) => i.id === id);
    expect(item?.clientName).toBeNull();
    const detail = await getJson<Detail>(otherCookie, `/api/invoices/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.clientName).toBeNull();
  });

  it("INVUI-01/03 : GET :id -> lignes, libellés, creditNoteId null ; avoir lié des deux côtés", async () => {
    const projectId = await seedProject(app, ownerCookie);
    const id = await createProjectDraft(projectId);

    const draftDetail = await getJson<Detail>(ownerCookie, `/api/invoices/${id}`);
    expect(draftDetail.status).toBe(200);
    expect(draftDetail.body.lines.length).toBe(1);
    expect(draftDetail.body.clientName).toBe("Client Factur");
    expect(draftDetail.body.projectTitle).toBeTruthy();
    expect(draftDetail.body.creditNoteId).toBeNull();

    const issued = (await (await issue(ownerCookie, id)).json()) as { invoiceNumber: string };
    const creditNote = await creditNoteOf(id);

    const original = await getJson<Detail>(ownerCookie, `/api/invoices/${id}`);
    expect(original.body.creditNoteId).toBe(creditNote.id);
    expect(original.body.creditNoteNumber).toBe(creditNote.invoiceNumber);

    const credit = await getJson<Detail>(ownerCookie, `/api/invoices/${creditNote.id}`);
    expect(credit.body.correctedInvoiceNumber).toBe(issued.invoiceNumber);
  });

  it("T-6-15 : GET :id d'une autre org -> 404 ; id inconnu ou non UUID -> 404", async () => {
    const draft = await createDraft(ownerCookie);
    expect((await getJson<unknown>(otherCookie, `/api/invoices/${draft.id}`)).status).toBe(404);
    expect((await getJson<unknown>(ownerCookie, "/api/invoices/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await getJson<unknown>(ownerCookie, "/api/invoices/pas-un-uuid")).status).toBe(404);
  });

  // === Revue Phase 6 : bornes des lignes libres, concurrence édition/émission, retard, avoir ===

  const freeLine = (overrides: Record<string, unknown>) => ({
    sourceType: "FREE",
    description: "Ligne",
    quantity: "1",
    unitPrice: "10",
    vatRate: 0.2,
    position: 0,
    ...overrides,
  });

  async function postDraftWithLine(line: Record<string, unknown>): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ clientOrgId: issuableClientId, freeLines: [freeLine(line)] }),
    });
  }

  it("CR-05 : taux de TVA hors [0,1] (ex. 5 pour 5 %) -> 400", async () => {
    expect((await postDraftWithLine({ vatRate: 5 })).status).toBe(400);
    expect((await postDraftWithLine({ vatRate: -0.2 })).status).toBe(400);
  });

  it("CR-05 : quantité nulle ou négative -> 400", async () => {
    expect((await postDraftWithLine({ quantity: "0" })).status).toBe(400);
    expect((await postDraftWithLine({ quantity: "0.00" })).status).toBe(400);
    expect((await postDraftWithLine({ quantity: "-1" })).status).toBe(400);
  });

  it("CR-06 : émission concurrente pendant un PATCH -> PATCH refusé, lignes figées", async () => {
    const draft = await createDraft(ownerCookie);
    const before = await app.basePrisma.invoiceLine.count({ where: { invoiceId: draft.id } });

    // Émission simulée : verrou FOR UPDATE sur la facture, statut ISSUED commité après un délai.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const issuing = app.basePrisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${draft.id} FOR UPDATE`;
      await tx.invoice.update({ where: { id: draft.id }, data: { status: "ISSUED" } as never });
      await gate;
    });
    await new Promise((r) => setTimeout(r, 200));

    const patch = fetch(`${app.baseUrl}/api/invoices/${draft.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ freeLines: [freeLine({ description: "INJECTEE", unitPrice: "999" })] }),
    });
    await new Promise((r) => setTimeout(r, 300));
    release();
    await issuing;

    expect((await patch).status).toBe(403);
    expect(await app.basePrisma.invoiceLine.count({ where: { invoiceId: draft.id } })).toBe(before);
    expect(await app.basePrisma.invoiceLine.count({ where: { invoiceId: draft.id, description: "INJECTEE" } })).toBe(0);
  });

  it("WR-01 : échéance = aujourd'hui (calendrier Europe/Paris) -> pas en retard, relance refusée", async () => {
    const parisToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: issuableClientId, dueDate: `${parisToday}T00:00:00.000Z` }),
    });
    const { id } = (await res.json()) as { id: string };
    expect((await issue(ownerCookie, id)).status).toBe(201);

    const list = (await getJson<{ id: string; overdue: boolean }[]>(ownerCookie, "/api/invoices")).body;
    expect(list.find((i) => i.id === id)?.overdue).toBe(false);
    expect((await reminder(ownerCookie, id)).status).toBe(400);
  });

  it("WR-02 : facture avoirée en retard -> hors filtre overdue, relance refusée", async () => {
    const draft = await createDraft(ownerCookie); // échéance passée
    expect((await issue(ownerCookie, draft.id)).status).toBe(201);
    await creditNoteOf(draft.id);

    const overdue = (await getJson<{ id: string }[]>(ownerCookie, "/api/invoices?overdue=true")).body;
    expect(overdue.map((i) => i.id)).not.toContain(draft.id);
    expect((await reminder(ownerCookie, draft.id)).status).toBe(400);
  });

  // === v1.3 P2 : catégorie d'opération et adresse de livraison du brouillon (D-05, D-12) ===

  async function patchInvoice(id: string, body: unknown): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify(body),
    });
  }

  const DELIVERY = { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "fr" };

  it("D-05/D-12 : PATCH catégorie + adresse -> 200, pays normalisé en FR ; SERVICES efface l'adresse", async () => {
    const draft = await createDraft(ownerCookie);

    const res = await patchInvoice(draft.id, { operationCategory: "GOODS", deliveryAddress: DELIVERY });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { operationCategory: string; deliveryAddress: { country: string } };
    expect(body.operationCategory).toBe("GOODS");
    expect(body.deliveryAddress).toEqual({ ...DELIVERY, country: "FR" });

    const back = await patchInvoice(draft.id, { operationCategory: "SERVICES" });
    expect(back.status).toBe(200);
    expect(((await back.json()) as { deliveryAddress: unknown }).deliveryAddress).toBeNull();
  });

  it("D-12 : adresse invalide (pays absent ou ZZ, rue de 201 caractères) ou catégorie inconnue -> 400", async () => {
    const draft = await createDraft(ownerCookie);
    const bad = [
      { deliveryAddress: { street: "x", postalCode: "1", city: "y" } },
      { deliveryAddress: { ...DELIVERY, country: "ZZ" } },
      { deliveryAddress: { ...DELIVERY, street: "a".repeat(201) } },
      { operationCategory: "OTHER" },
    ];
    for (const body of bad) {
      expect((await patchInvoice(draft.id, body)).status).toBe(400);
    }
  });

  it("revue 02-04 : tableau, adresse blanche ou catégorie null -> 400, base inchangée", async () => {
    const draft = await createDraft(ownerCookie);
    expect((await patchInvoice(draft.id, { operationCategory: "GOODS", deliveryAddress: DELIVERY })).status).toBe(200);
    const bad = [
      { deliveryAddress: [DELIVERY] },
      { deliveryAddress: [] },
      { deliveryAddress: { ...DELIVERY, street: "   " } },
      { deliveryAddress: { ...DELIVERY, postalCode: "  " } },
      { deliveryAddress: { ...DELIVERY, city: "\t" } },
      { deliveryAddress: { ...DELIVERY, country: "  " } },
      { operationCategory: null },
    ];
    for (const body of bad) {
      expect((await patchInvoice(draft.id, body)).status).toBe(400);
    }
    const after = (await getJson<{ operationCategory: string; deliveryAddress: unknown }>(
      ownerCookie,
      `/api/invoices/${draft.id}`,
    )).body;
    expect(after.operationCategory).toBe("GOODS");
    expect(after.deliveryAddress).toEqual({ ...DELIVERY, country: "FR" });
  });

  it("revue 02-04 : adresse valide entourée d'espaces -> 200, stockée sans espaces", async () => {
    const draft = await createDraft(ownerCookie);
    const res = await patchInvoice(draft.id, {
      operationCategory: "GOODS",
      deliveryAddress: { street: "  3 rue du Dépôt ", postalCode: " 13001 ", city: " Marseille  ", country: " fr " },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { deliveryAddress: unknown }).deliveryAddress).toEqual({
      ...DELIVERY,
      country: "FR",
    });
  });

  it("T-02-17 : sellerSnapshot dans le PATCH est ignoré (whitelist)", async () => {
    const draft = await createDraft(ownerCookie);
    const res = await patchInvoice(draft.id, { sellerSnapshot: { name: "Pirate" }, operationCategory: "MIXED" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { sellerSnapshot: unknown }).sellerSnapshot).toBeNull();
  });

  it("T-02-16 : PATCH catégorie sur une facture ISSUED -> 403", async () => {
    const draft = await createDraft(ownerCookie);
    expect((await issue(ownerCookie, draft.id)).status).toBe(201);
    expect((await patchInvoice(draft.id, { operationCategory: "GOODS" })).status).toBe(403);
  });

  // === Phase 7 (07-14) : numéro d'engagement Chorus Pro du brouillon (D-15) ===

  it("D-15 : PATCH commitmentNumber -> 200, relu par GET, rogné ; vide l'efface", async () => {
    const draft = await createDraft(ownerCookie);
    expect(((await getJson<{ commitmentNumber: unknown }>(ownerCookie, `/api/invoices/${draft.id}`)).body).commitmentNumber).toBeNull();

    const res = await patchInvoice(draft.id, { commitmentNumber: "  EJ-2026-0042 " });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { commitmentNumber: string }).commitmentNumber).toBe("EJ-2026-0042");
    const back = (await getJson<{ commitmentNumber: string }>(ownerCookie, `/api/invoices/${draft.id}`)).body;
    expect(back.commitmentNumber).toBe("EJ-2026-0042");

    const cleared = await patchInvoice(draft.id, { commitmentNumber: "   " });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as { commitmentNumber: unknown }).commitmentNumber).toBeNull();
  });

  it("D-15 : commitmentNumber de 101 caractères ou avec caractère de contrôle -> 400, valeur inchangée", async () => {
    const draft = await createDraft(ownerCookie);
    expect((await patchInvoice(draft.id, { commitmentNumber: "EJ-1" })).status).toBe(200);
    expect((await patchInvoice(draft.id, { commitmentNumber: "a".repeat(100) })).status).toBe(200);
    for (const bad of ["a".repeat(101), "EJ\u0000-1", "EJ\n1", "EJ\uFFFE1", "EJ\uFFFF1", 42]) {
      expect((await patchInvoice(draft.id, { commitmentNumber: bad })).status).toBe(400);
    }
    const after = (await getJson<{ commitmentNumber: string }>(ownerCookie, `/api/invoices/${draft.id}`)).body;
    expect(after.commitmentNumber).toBe("a".repeat(100));
  });

  it("D-15 / T-07-43 : PATCH commitmentNumber sur une facture ISSUED -> 403, valeur inchangée", async () => {
    const draft = await createDraft(ownerCookie);
    expect((await patchInvoice(draft.id, { commitmentNumber: "EJ-2026-0042" })).status).toBe(200);
    expect((await issue(ownerCookie, draft.id)).status).toBe(201);
    // CR-01 : le client de ce spec est privé, le n° d'engagement résiduel est effacé à l'émission.
    const issued = (await getJson<{ commitmentNumber: string | null }>(ownerCookie, `/api/invoices/${draft.id}`)).body;
    expect(issued.commitmentNumber).toBeNull();

    expect((await patchInvoice(draft.id, { commitmentNumber: "EJ-AUTRE" })).status).toBe(403);
    const after = (await getJson<{ commitmentNumber: string | null }>(ownerCookie, `/api/invoices/${draft.id}`)).body;
    expect(after.commitmentNumber).toBeNull();
  });

  // === Phase 7 (07-04) : taux de TVA par ligne sur brouillon (D-07) ===

  async function patchLineVatRates(id: string, lineVatRates: unknown): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ lineVatRates }),
    });
  }

  // Un seul projet signé pour tout le bloc (un seul seedProject : chaque appel enchaîne le flux public de
  // signature, soumis au rate-limit). Le budget ne se facture qu'une fois par projet (D-09) : le brouillon
  // précédent est supprimé avant d'en créer un nouveau.
  let budgetProjectId: string | undefined;

  async function createBudgetDraft(): Promise<{ id: string; lineId: string }> {
    budgetProjectId ??= await seedProject(app, ownerCookie);
    const projectId = budgetProjectId;
    const previous = (await getJson<{ id: string }[]>(ownerCookie, `/api/invoices?projectId=${projectId}`)).body;
    for (const p of previous) {
      await fetch(`${app.baseUrl}/api/invoices/${p.id}`, { method: "DELETE", headers: { cookie: ownerCookie } });
    }
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ projectId, budgetLines: true, clientOrgId: issuableClientId }),
    });
    expect(res.status).toBe(201);
    const inv = (await res.json()) as { id: string; lines: { id: string; sourceType: string }[] };
    return { id: inv.id, lineId: inv.lines.find((l) => l.sourceType === "BUDGET")!.id };
  }

  it("D-07 : PATCH lineVatRates -> 200, taux relu sur la ligne BUDGET", async () => {
    const { id, lineId } = await createBudgetDraft();
    const res = await patchLineVatRates(id, [{ lineId, vatRate: 0.1 }]);
    expect(res.status).toBe(200);
    const detail = await getJson<{ lines: { id: string; vatRate: string }[] }>(ownerCookie, `/api/invoices/${id}`);
    expect(detail.body.lines.find((l) => l.id === lineId)?.vatRate).toBe("0.1");
  });

  it("D-07 : lineVatRates avec taux 5 ou lineId non UUID -> 400", async () => {
    const { id, lineId } = await createBudgetDraft();
    expect((await patchLineVatRates(id, [{ lineId, vatRate: 5 }])).status).toBe(400);
    expect((await patchLineVatRates(id, [{ lineId: "pas-un-uuid", vatRate: 0.1 }])).status).toBe(400);
  });

  it("D-07/D-11 : ligne de déduction ciblée -> 400 ; ligne BUDGET quand des déductions existent -> 400", async () => {
    const { id, lineId } = await createBudgetDraft();
    const deduction = await app.basePrisma.invoiceLine.create({
      data: {
        invoiceId: id,
        sourceType: "BUDGET",
        description: "Déduction acompte",
        quantity: "-1",
        unitPrice: "50",
        vatRate: "0.2",
        position: 99,
      },
    });
    expect((await patchLineVatRates(id, [{ lineId: deduction.id, vatRate: 0.1 }])).status).toBe(400);
    expect((await patchLineVatRates(id, [{ lineId, vatRate: 0.1 }])).status).toBe(400);
  });

  it("CR-03 : PATCH lineVatRates sur org FRANCHISE -> 400, taux inchangé", async () => {
    const { id, lineId } = await createBudgetDraft();
    const before = await app.basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: lineId } });
    try {
      await app.basePrisma.organization.update({ where: { id: orgAId }, data: { vatRegime: "FRANCHISE" } });
      expect((await patchLineVatRates(id, [{ lineId, vatRate: 0.1 }])).status).toBe(400);
      const line = await app.basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: lineId } });
      expect(line.vatRate.toString()).toBe(before.vatRate.toString());
    } finally {
      await app.basePrisma.organization.update({ where: { id: orgAId }, data: { vatRegime: "NORMAL" } });
    }
  });

  it("D-20 : POST et PATCH freeLines sur org FRANCHISE -> lignes FREE à 0, sans 400", async () => {
    const freeLine = { sourceType: "FREE", description: "Libre", quantity: "1", unitPrice: "10", vatRate: 0.2, position: 0 };
    const headers = { "content-type": "application/json", cookie: ownerCookie };
    let invoiceId: string | undefined;
    try {
      await app.basePrisma.organization.update({ where: { id: orgAId }, data: { vatRegime: "FRANCHISE" } });
      const created = await fetch(`${app.baseUrl}/api/invoices`, {
        method: "POST",
        headers,
        body: JSON.stringify({ clientOrgId: issuableClientId, freeLines: [freeLine] }),
      });
      expect(created.status).toBe(201);
      const inv = (await created.json()) as { id: string; lines: { sourceType: string; vatRate: string }[] };
      invoiceId = inv.id;
      expect(inv.lines.find((l) => l.sourceType === "FREE")?.vatRate).toBe("0");

      const patched = await fetch(`${app.baseUrl}/api/invoices/${inv.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ freeLines: [freeLine] }),
      });
      expect(patched.status).toBe(200);
      const rows = await app.basePrisma.invoiceLine.findMany({ where: { invoiceId: inv.id, sourceType: "FREE" } });
      expect(rows.map((r) => r.vatRate.toString())).toEqual(["0"]);
    } finally {
      await app.basePrisma.organization.update({ where: { id: orgAId }, data: { vatRegime: "NORMAL" } });
      if (invoiceId) {
        await fetch(`${app.baseUrl}/api/invoices/${invoiceId}`, { method: "DELETE", headers: { cookie: ownerCookie } });
      }
    }
  });

  // === Phase 7 (07-04) : gardes double facturation ===

  const postInvoice = (body: Record<string, unknown>): Promise<Response> =>
    fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ clientOrgId: issuableClientId, ...body }),
    });

  it("D-09 : budget déjà facturé sur le projet -> 409 avec invoiceId du brouillon existant", async () => {
    const { id } = await createBudgetDraft();
    const res = await postInvoice({ projectId: budgetProjectId, budgetLines: true });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { message: string; invoiceId: string };
    expect(body.invoiceId).toBe(id);
    expect(body.message).toBe("Le budget du projet est déjà facturé.");
  });

  it("D-10 : timeEntryIds sans projet -> 400 ; saisie d'un autre projet -> 400, saisie non réclamée", async () => {
    expect((await postInvoice({ timeEntryIds: ["00000000-0000-4000-8000-000000000000"] })).status).toBe(400);

    budgetProjectId ??= await seedProject(app, ownerCookie);
    const otherProjectId = await seedProject(app, ownerCookie);
    const other = await app.basePrisma.project.findUniqueOrThrow({ where: { id: otherProjectId } });
    const entry = await app.basePrisma.timeEntry.create({
      data: {
        orgId: other.orgId,
        projectId: otherProjectId,
        userId: "user-d10",
        date: new Date("2026-03-02T00:00:00.000Z"),
        durationMinutes: 60,
        hourlyRate: "100",
        status: "APPROVED",
        billable: true,
      },
    });

    const res = await postInvoice({ projectId: budgetProjectId, timeEntryIds: [entry.id] });
    expect(res.status).toBe(400);
    const after = await app.basePrisma.timeEntry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(after.invoicedAt).toBeNull();
  });
});
