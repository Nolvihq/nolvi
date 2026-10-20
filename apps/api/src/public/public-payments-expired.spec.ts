import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup } from "../test-helpers/time-fixtures";

// D-03 / D-08 : GET /api/public/payments/:token pour un lien de facture expiré ou révoqué -> 410 minimal.
// Postgres réel ; Stripe stubbé (retrieve compte les appels : aucun appel Stripe pour un lien expiré).

const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_DAY = 86_400_000;
const ORG_NAME = "ExpiredOrg";
const CONTACT_EMAIL = "contact@agence.fr";
const SECRET = "test-payment-link-secret-min-32-chars-ok";
const UNKNOWN_TOKEN_BYTES = 32;

const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};

interface PayLinkBody {
  paymentToken: string;
}

describe("e2e GET /api/public/payments/:token — lien expiré (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let ownerEmail: string;
  let orgId: string;
  let clientId: string;
  let retrieveCalls = 0;
  const canceledIds = new Set<string>();

  async function issuedInvoice(): Promise<string> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    expect(draft.status).toBe(201);
    const id = ((await draft.json()) as { id: string }).id;
    const issue = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers: { cookie: ownerCookie } });
    expect(issue.status).toBe(201);
    return id;
  }

  async function link(path: string): Promise<PayLinkBody> {
    const res = await fetch(`${app.baseUrl}/api/invoices/${path}`, { method: "POST", headers: { cookie: ownerCookie } });
    expect([200, 201]).toContain(res.status);
    return (await res.json()) as PayLinkBody;
  }

  function publicGet(token: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/public/payments/${token}`);
  }

  async function setContact(contactEmail: string | null): Promise<void> {
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { contactEmail } });
  }

  async function expireActiveLink(invoiceId: string): Promise<void> {
    await app.basePrisma.payment.updateMany({
      where: { invoiceId, tokenRevokedAt: null },
      data: { tokenExpiresAt: new Date(Date.now() - MS_PER_DAY) },
    });
  }

  beforeAll(async () => {
    process.env.PAYMENT_LINK_SECRET = SECRET;
    process.env.PAYMENT_LINK_KID = "v1";
    const stripeStub = {
      paymentIntents: {
        create: async () => {
          const id = `pi_exp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          return { id, client_secret: `${id}_secret` };
        },
        retrieve: async (id: string) => {
          retrieveCalls += 1;
          return { id, client_secret: `${id}_secret`, status: canceledIds.has(id) ? "canceled" : "requires_payment_method" };
        },
        cancel: async (id: string) => {
          canceledIds.add(id);
          return { id, status: "canceled" };
        },
      },
    };
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripeStub });

    const owner = await signup(app, "exp-owner");
    ownerCookie = owner.cookie;
    ownerEmail = owner.email;
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ name: ORG_NAME, slug: `exp-org-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, ownerCookie, orgId);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("lien régénéré (ancien révoqué) -> 410 avec exactement { expired, orgName, contactEmail }", async () => {
    await setContact(CONTACT_EMAIL);
    const id = await issuedInvoice();
    const first = await link(`${id}/pay-link`);
    await link(`${id}/pay-link/regenerate`);

    const res = await publicGet(first.paymentToken);
    expect(res.status).toBe(410);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["contactEmail", "expired", "orgName"]);
    expect(body).toEqual({ expired: true, orgName: ORG_NAME, contactEmail: CONTACT_EMAIL });
  });

  it("lien actif dont tokenExpiresAt est dans le passé -> 410, sans fuite ni appel Stripe", async () => {
    await setContact(CONTACT_EMAIL);
    const id = await issuedInvoice();
    const active = await link(`${id}/pay-link`);
    await expireActiveLink(id);
    const invoice = await app.basePrisma.invoice.findUnique({ where: { id } });
    const number = (invoice as { invoiceNumber: string | null }).invoiceNumber;

    const callsBefore = retrieveCalls;
    const res = await publicGet(active.paymentToken);
    expect(res.status).toBe(410);
    const raw = JSON.stringify(await res.json());
    expect(JSON.parse(raw)).toEqual({ expired: true, orgName: ORG_NAME, contactEmail: CONTACT_EMAIL });
    for (const forbidden of ["amountCents", "invoice", "clientSecret", "_secret", "Prestation"]) {
      expect(raw).not.toContain(forbidden);
    }
    if (number) expect(raw).not.toContain(number);
    expect(retrieveCalls).toBe(callsBefore);
  });

  it("contactEmail non renseigné -> contactEmail null, jamais l'email de l'owner (T-01-36)", async () => {
    await setContact(null);
    const id = await issuedInvoice();
    const active = await link(`${id}/pay-link`);
    await expireActiveLink(id);

    const res = await publicGet(active.paymentToken);
    expect(res.status).toBe(410);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ expired: true, orgName: ORG_NAME, contactEmail: null });
    expect(text).not.toContain(ownerEmail);
  });

  it("token inconnu -> 404 sans nom d'agence", async () => {
    const res = await publicGet(randomBytes(UNKNOWN_TOKEN_BYTES).toString("hex"));
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain(ORG_NAME);
  });

  it("facture payée puis lien expiré -> 200 alreadyPaid (PAID prime)", async () => {
    const id = await issuedInvoice();
    const active = await link(`${id}/pay-link`);
    const paid = await fetch(`${app.baseUrl}/api/invoices/${id}/mark-paid`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ method: "TRANSFER" }),
    });
    expect([200, 201, 204]).toContain(paid.status);
    await expireActiveLink(id);

    const res = await publicGet(active.paymentToken);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { alreadyPaid: boolean; clientSecret: string | null };
    expect(body.alreadyPaid).toBe(true);
    expect(body.clientSecret).toBeNull();
  });

  it("lien de facture actif non expiré -> 200 avec clientSecret", async () => {
    const id = await issuedInvoice();
    const active = await link(`${id}/pay-link`);
    const res = await publicGet(active.paymentToken);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { clientSecret: string | null }).clientSecret).toBeTruthy();
  });
});
