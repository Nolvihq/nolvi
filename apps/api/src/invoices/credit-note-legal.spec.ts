import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// LEGAL-04 sur l'avoir par HTTP (T-02-19/20) : la garde légale refuse en 400 avant toute allocation du numéro AV.
// Postgres RÉEL, aucun mock.

const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];

interface MissingBody {
  code?: string;
  missing?: { scope: string; field: string; kind: string; group: string }[];
}

describe("e2e garde légale de l'avoir (LEGAL-04)", () => {
  let app: TestApp;
  let ownerCookie: string;
  let orgId: string;

  const post = (path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function issuedInvoice(clientId: string): Promise<string> {
    const created = await post("/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: clientId,
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    expect((await post(`/api/invoices/${id}/issue`)).status).toBe(201);
    return id;
  }

  beforeAll(async () => {
    app = await bootTestApp();
    const owner = await signup(app, "cn-legal-owner");
    ownerCookie = owner.cookie;
    const res = await fetch(`${app.baseUrl}/api/auth/organization/create`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ name: "CnLegal", slug: `cn-legal-${Date.now()}` }),
    });
    orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, ownerCookie, orgId);
    await seedIssuableIdentity(app, orgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("client devenu public avec un SIREN 9 chiffres : avoir refusé 400 LEGAL_IDENTITY_INCOMPLETE, aucun avoir créé", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const invoiceId = await issuedInvoice(clientId);
    await app.basePrisma.clientOrg.update({ where: { id: clientId }, data: { isPublicEntity: true, siren: ISSUABLE_SIREN } });

    const res = await post(`/api/invoices/${invoiceId}/credit-note`);

    expect(res.status).toBe(400);
    const body = (await res.json()) as MissingBody;
    expect(body.code).toBe("LEGAL_IDENTITY_INCOMPLETE");
    expect(body.missing).toEqual([{ scope: "buyer", field: "siret", kind: "missing", group: "legal" }]);
    expect(await app.basePrisma.invoice.count({ where: { correctedInvoiceId: invoiceId } })).toBe(0);
  });

  it("une fois le SIRET client corrigé, le même avoir est créé en 201 avec un numéro AV", async () => {
    const clientId = await createIssuableClient(app, orgId);
    const invoiceId = await issuedInvoice(clientId);
    await app.basePrisma.clientOrg.update({ where: { id: clientId }, data: { isPublicEntity: true, siren: ISSUABLE_SIREN } });
    expect((await post(`/api/invoices/${invoiceId}/credit-note`)).status).toBe(400);

    await app.basePrisma.clientOrg.update({ where: { id: clientId }, data: { siren: "73282932000009" } });
    const res = await post(`/api/invoices/${invoiceId}/credit-note`);

    expect(res.status).toBe(201);
    expect(((await res.json()) as { invoiceNumber: string }).invoiceNumber).toMatch(/^AV-\d{4}-\d{4}$/);
  });
});
