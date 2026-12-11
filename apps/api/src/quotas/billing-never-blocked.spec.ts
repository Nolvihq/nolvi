import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { contentHashOf } from "../test-helpers/public-proposal";

// Régression D-09 (obligation légale) : quotas IA et PDF à 0 et IA coupée pour l'org, la facturation et les
// liens clients répondent comme avant. Un seul boot ; le contrôle final (PDF de proposition authentifié -> 429)
// prouve que le quota est bien actif dans ce même boot, donc que les autres réponses ne tiennent pas à un
// quota inopérant. Postgres réel, Chromium réel, Factur-X best-effort comme en production.

const CREATE_ORG = "/api/auth/organization/create";
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };
const FREE_LINE_DRAFT = {
  dueDate: "2035-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};

describe("D-09 : quotas atteints et IA coupée ne bloquent jamais la facturation ni les liens clients", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let clientOrgId: string;

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function issuedInvoiceId(): Promise<string> {
    const created = await send("POST", "/api/invoices", { ...FREE_LINE_DRAFT, clientOrgId });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const issued = await send("POST", `/api/invoices/${id}/issue`);
    expect(issued.status).toBe(201);
    return id;
  }

  async function sentProposal(): Promise<{ id: string; token: string }> {
    const contact = (await (await send("POST", "/api/contacts", { name: "Client", email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test` })).json()) as { id: string };
    const deal = (await (await send("POST", "/api/deals", { title: "Deal", contactId: contact.id, status: "LEAD" })).json()) as { id: string };
    const proposal = (await (await send("POST", "/api/proposals", { dealId: deal.id, title: "Proposition", bodyJson: DOC })).json()) as { id: string };
    expect((await send("POST", `/api/proposals/${proposal.id}/lines`, { description: "Item", quantity: 1, unitPrice: 100, position: 0 })).status).toBe(201);
    const sent = await send("POST", `/api/proposals/${proposal.id}/send`);
    expect([200, 201]).toContain(sent.status);
    const { token } = (await sent.json()) as { token: string };
    return { id: proposal.id, token };
  }

  beforeAll(async () => {
    app = await bootTestApp({
      env: { QUOTA_AI_PER_MONTH: "0", QUOTA_PDF_PER_MONTH: "0", AI_PROVIDER: "anthropic", NOLVI_AI_MODEL: "claude-test", ANTHROPIC_API_KEY: "sk-ant-api03-test" },
    });
    owner = await signup(app, "billing-owner");
    const orgRes = await send("POST", CREATE_ORG, { name: "BillingOrg", slug: `billing-org-${Date.now()}` });
    expect([200, 201]).toContain(orgRes.status);
    orgId = ((await orgRes.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    clientOrgId = await createIssuableClient(app, orgId);

    const disabled = await send("PATCH", "/api/orgs/me/ai", { enabled: false });
    expect(disabled.status).toBe(200);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("facture : émission, PDF, avoir et Factur-X répondent comme avant", async () => {
    const invoiceId = await issuedInvoiceId();

    const pdf = await send("GET", `/api/invoices/${invoiceId}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toContain("application/pdf");

    const facturx = await send("GET", `/api/invoices/${invoiceId}/facturx`);
    expect(facturx.status).not.toBe(429);
    const facturxBody = await facturx.text();
    expect(facturxBody).not.toContain("AI_DISABLED_FOR_ORG");
    expect(facturxBody).not.toContain("QUOTA_EXCEEDED");

    const creditNote = await send("POST", `/api/invoices/${invoiceId}/credit-note`);
    expect(creditNote.status).toBe(201);
  });

  it("proposition : PDF public par jeton et signature client réussissent", async () => {
    const { token } = await sentProposal();

    const publicPdf = await fetch(`${app.baseUrl}/api/public/proposals/${token}/pdf`);
    expect(publicPdf.status).toBe(200);
    expect(publicPdf.headers.get("content-type")).toContain("application/pdf");

    const signed = await fetch(`${app.baseUrl}/api/public/proposals/${token}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signerName: "Bob", signerEmail: "bob@client.test", consent: true, contentHash: await contentHashOf(app.baseUrl, token) }),
    });
    expect([200, 201]).toContain(signed.status);
  });

  it("contrôle : le PDF de proposition authentifié et la génération IA sont bien refusés dans ce même boot", async () => {
    const { id } = await sentProposal();

    const pdf = await send("GET", `/api/proposals/${id}/pdf`);
    expect(pdf.status).toBe(429);
    expect(((await pdf.json()) as { code: string }).code).toBe("QUOTA_EXCEEDED");

    const generate = await send("POST", "/api/proposals/generate", { dealId: "00000000-0000-0000-0000-000000000000", brief: "Brief." });
    expect(generate.status).toBe(403);
    expect(((await generate.json()) as { code: string }).code).toBe("AI_DISABLED_FOR_ORG");
  });
});
