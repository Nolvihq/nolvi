import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import { parisToday } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de la notice d'encaissement (212) créée à l'encaissement (EINV-04, D-01, D-02) : Postgres réel, faux adaptateur,
// aucun appel réseau. Prouve que la notice naît dans la même transaction que le passage PAYÉ.

const CREATE_ORG = "/api/auth/organization/create";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];

interface TestOrg {
  orgId: string;
  cookie: string;
}

describe("notice d'encaissement : naissance à l'encaissement (real Postgres)", () => {
  let app: TestApp;

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function newOrg(label: string): Promise<TestOrg> {
    const owner = await signup(app, label);
    const res = await post(owner.cookie, CREATE_ORG, {
      name: label,
      slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    return { orgId, cookie: owner.cookie };
  }

  async function connect(orgId: string): Promise<void> {
    await app.basePrisma.eInvoiceConnection.create({
      data: { orgId, status: "ACTIVE", activatedAt: new Date(Date.now() - 60_000) },
    });
  }

  // Brouillon puis émission : renvoie l'id de la facture émise.
  async function issuedInvoice(org: TestOrg, clientOrgId: string): Promise<string> {
    const draft = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId,
    });
    expect(draft.status).toBe(201);
    const id = ((await draft.json()) as { id: string }).id;
    expect((await post(org.cookie, `/api/invoices/${id}/issue`)).status).toBe(201);
    return id;
  }

  const markPaid = (org: TestOrg, invoiceId: string): Promise<Response> =>
    post(org.cookie, `/api/invoices/${invoiceId}/mark-paid`, { method: "TRANSFER" });

  const transmissionOf = (invoiceId: string) =>
    app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId }, include: { events: true } });

  const noticesOf = (invoiceId: string) => app.basePrisma.invoiceCollectionNotice.findMany({ where: { invoiceId } });

  beforeAll(async () => {
    app = await bootTestApp({
      disableThrottle: true,
      paPort: new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } }),
    });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tracer : l'owner marque payée une facture déposée, sa notice est QUEUED dans la même transaction", async () => {
    const org = await newOrg("NoticeTracer");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    const before = await transmissionOf(invoiceId);
    await app.basePrisma.invoiceTransmission.update({
      where: { id: before.id },
      data: { status: "DEPOSITED", paInvoiceId: "pa-notice-tracer" },
    });
    expect(await noticesOf(invoiceId)).toHaveLength(0);

    const res = await markPaid(org, invoiceId);

    expect(res.status).toBe(200);
    const notices = await noticesOf(invoiceId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      orgId: org.orgId,
      transmissionId: before.id,
      status: "QUEUED",
      paidOn: parisToday(new Date()),
      lastErrorCode: null,
    });
    expect(notices[0].nextAttemptAt).not.toBeNull();
    expect(notices[0].reportedData).toEqual([{ vatRatePercent: expect.any(String), amount: "120.00" }]);
    const kinds = (await transmissionOf(invoiceId)).events.map((e) => e.kind);
    expect(kinds.filter((kind) => kind === "COLLECTION_QUEUED")).toHaveLength(1);
  });
});
