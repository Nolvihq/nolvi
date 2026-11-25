import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de l'outbox de transmission (EINV-02, D-07, D-08) : Postgres réel, aucun mock, aucun appel réseau.
// Prouve que l'émission crée la ligne de transmission dans la même transaction que l'allocation du numéro.

const CREATE_ORG = "/api/auth/organization/create";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];

interface TestOrg {
  orgId: string;
  cookie: string;
}

describe("outbox de transmission : naissance à l'émission (real Postgres)", () => {
  let app: TestApp;

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  // Org complète (identité vendeur émettable) avec un owner connecté.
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

  // Connexion PA posée par basePrisma (orgId explicite), activée à `activatedAt`.
  async function connect(
    orgId: string,
    status: "ACTIVE" | "BLOCKED" | "DISCONNECTED" = "ACTIVE",
    activatedAt: Date = new Date(Date.now() - 60_000),
  ): Promise<void> {
    await app.basePrisma.eInvoiceConnection.create({ data: { orgId, status, activatedAt } });
  }

  async function draft(org: TestOrg, clientOrgId?: string): Promise<string> {
    const res = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      ...(clientOrgId ? { clientOrgId } : {}),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function issue(org: TestOrg, invoiceId: string): Promise<void> {
    const res = await post(org.cookie, `/api/invoices/${invoiceId}/issue`);
    expect(res.status).toBe(201);
  }

  const transmissionsOf = (orgId: string) =>
    app.basePrisma.invoiceTransmission.findMany({ where: { orgId }, include: { events: true } });

  beforeAll(async () => {
    app = await bootTestApp();
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tracer : une facture émise avec une connexion active naît avec une transmission PENDING et un événement QUEUED", async () => {
    const org = await newOrg("OutboxTracer");
    await connect(org.orgId);
    const invoiceId = await draft(org, await createIssuableClient(app, org.orgId));

    await issue(org, invoiceId);

    const invoice = await app.basePrisma.invoice.findFirstOrThrow({ where: { id: invoiceId, orgId: org.orgId } });
    expect(invoice.status).toBe("ISSUED");
    const rows = await transmissionsOf(org.orgId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ invoiceId, status: "PENDING", reasonCode: null });
    expect(rows[0].nextAttemptAt).not.toBeNull();
    expect(rows[0].events.map((e) => e.kind)).toEqual(["QUEUED"]);
    expect(rows[0].events[0].orgId).toBe(org.orgId);
  });
});
