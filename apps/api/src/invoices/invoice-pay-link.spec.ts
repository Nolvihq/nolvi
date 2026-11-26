import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { derivePaymentToken, hashPaymentToken } from "@kessel/payments";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// PROD-01 / PROD-02 — liens de paiement de facture expirables (D-01), régénérables (D-02), ré-affichés par
// trousseau sans jamais réécrire l'empreinte (D-05). Postgres réel ; Stripe stubbé.

const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_DAY = 86_400_000;
const EXPIRY_TOLERANCE_DAYS = 0.1;
const TTL_DAYS = 30;
const CANCEL_CONFLICT = "Un paiement est en cours sur ce lien. Réessayez dans quelques minutes.";
const SECRET_A = "test-payment-link-secret-min-32-chars-ok";
const SECRET_B = "rotated-payment-link-secret-32-chars-minimum";

const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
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

interface PayLinkBody {
  clientSecret: string;
  paymentToken: string;
  url: string;
  expiresAt: string;
}

describe("e2e liens de paiement — expiration, régénération, rotation (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let viewerCookie: string;
  let outsiderCookie: string;
  let orgId: string;
  let clientId: string;
  const canceledIds = new Set<string>();
  let cancelStatus = "canceled";

  async function createOrgFor(cookie: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name,
        slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, cookie, id);
    return id;
  }

  async function issuedInvoice(): Promise<string> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    expect(draft.status).toBe(201);
    const id = ((await draft.json()) as { id: string }).id;
    const issue = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(issue.status).toBe(201);
    return id;
  }

  function post(path: string, cookie: string = ownerCookie): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${path}`, { method: "POST", headers: { cookie } });
  }

  async function payLink(id: string): Promise<PayLinkBody> {
    const res = await post(`${id}/pay-link`);
    expect([200, 201]).toContain(res.status);
    return (await res.json()) as PayLinkBody;
  }

  async function regenerate(id: string): Promise<PayLinkBody> {
    const res = await post(`${id}/pay-link/regenerate`);
    expect([200, 201]).toContain(res.status);
    return (await res.json()) as PayLinkBody;
  }

  function publicGet(token: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/public/payments/${token}`);
  }

  function payments(invoiceId: string) {
    return app.basePrisma.payment.findMany({ where: { invoiceId }, orderBy: { createdAt: "asc" } });
  }

  beforeAll(async () => {
    const stripeStub = {
      paymentIntents: {
        create: async () => {
          const id = `pi_pl_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          return { id, client_secret: `${id}_secret` };
        },
        retrieve: async (id: string) => ({
          id,
          client_secret: `${id}_secret`,
          status: canceledIds.has(id) ? "canceled" : "requires_payment_method",
        }),
        cancel: async (id: string) => {
          if (cancelStatus === "canceled") canceledIds.add(id);
          return { id, status: cancelStatus };
        },
      },
    };
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripeStub });

    ownerCookie = (await signup(app, "pl-owner")).cookie;
    orgId = await createOrgFor(ownerCookie, "PayLinkOrg");
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);

    const viewer = await signup(app, "pl-viewer");
    await addMember(app, ownerCookie, orgId, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, orgId);
    viewerCookie = viewer.cookie;

    const outsider = await signup(app, "pl-outsider");
    await createOrgFor(outsider.cookie, "PayLinkOutsider");
    outsiderCookie = outsider.cookie;
  });

  afterEach(() => {
    cancelStatus = "canceled";
    process.env.PAYMENT_LINK_SECRET = SECRET_A;
    process.env.PAYMENT_LINK_KID = "v1";
    delete process.env.PAYMENT_LINK_SECRET_PREVIOUS;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("D-01 expiration", () => {
    it("crée un lien expirant dans 30 jours avec tokenKid v1", async () => {
      const id = await issuedInvoice();
      const link = await payLink(id);
      const deltaDays = (Date.parse(link.expiresAt) - Date.now()) / MS_PER_DAY;
      expect(Math.abs(deltaDays - TTL_DAYS)).toBeLessThan(EXPIRY_TOLERANCE_DAYS);
      const [row] = await payments(id);
      expect(row.tokenKid).toBe("v1");
      expect(row.tokenExpiresAt?.toISOString()).toBe(link.expiresAt);
    });

    it("un second appel renvoie le même lien sans écriture", async () => {
      const id = await issuedInvoice();
      const first = await payLink(id);
      const [before] = await payments(id);
      const second = await payLink(id);
      expect(second.url).toBe(first.url);
      expect(second.expiresAt).toBe(first.expiresAt);
      const rows = await payments(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].paymentTokenHash).toBe(before.paymentTokenHash);
    });

    it("un lien expiré est révoqué et remplacé", async () => {
      const id = await issuedInvoice();
      const first = await payLink(id);
      const [old] = await payments(id);
      await app.basePrisma.payment.update({
        where: { id: old.id },
        data: { tokenExpiresAt: new Date(Date.now() - MS_PER_DAY) },
      });
      const second = await payLink(id);
      expect(second.url).not.toBe(first.url);
      const rows = await payments(id);
      expect(rows).toHaveLength(2);
      expect(rows[0].tokenRevokedAt).not.toBeNull();
      expect(rows[1].tokenRevokedAt).toBeNull();
    });
  });

  describe("D-02 régénération", () => {
    it("révoque l'ancien lien et n'en laisse qu'un actif", async () => {
      const id = await issuedInvoice();
      const first = await payLink(id);
      const second = await regenerate(id);
      expect(second.url).not.toBe(first.url);
      const rows = await payments(id);
      expect(rows[0].tokenRevokedAt).not.toBeNull();
      expect(rows[0].status).toBe("FAILED");
      expect(rows.filter((row) => row.status === "PENDING" && row.tokenRevokedAt === null)).toHaveLength(1);
      expect((await publicGet(first.paymentToken)).status).not.toBe(200);
      expect((await publicGet(second.paymentToken)).status).toBe(200);
    });

    it("PI non annulable -> 409 sans aucune écriture", async () => {
      const id = await issuedInvoice();
      await payLink(id);
      const before = await payments(id);
      cancelStatus = "requires_capture";
      const res = await post(`${id}/pay-link/regenerate`);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { message: string }).message).toBe(CANCEL_CONFLICT);
      const after = await payments(id);
      expect(after).toHaveLength(1);
      expect(after[0].tokenRevokedAt).toBeNull();
      expect(after[0].status).toBe(before[0].status);
    });

    it("facture payée -> 400", async () => {
      const id = await issuedInvoice();
      const paid = await fetch(`${app.baseUrl}/api/invoices/${id}/mark-paid`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ method: "TRANSFER" }),
      });
      expect([200, 201, 204]).toContain(paid.status);
      expect((await post(`${id}/pay-link/regenerate`)).status).toBe(400);
    });

    it("autre organisation -> 404, viewer -> 403", async () => {
      const id = await issuedInvoice();
      expect((await post(`${id}/pay-link/regenerate`, outsiderCookie)).status).toBe(404);
      expect((await post(`${id}/pay-link/regenerate`, viewerCookie)).status).toBe(403);
    });
  });

  describe("I18N-01 refus d'un lien de paiement dans la langue de la requête", () => {
    async function creditNoteId(): Promise<string> {
      const res = await post(`${await issuedInvoice()}/credit-note`);
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    }

    function payLinkWith(id: string, headers: Record<string, string>): Promise<Response> {
      return fetch(`${app.baseUrl}/api/invoices/${id}/pay-link`, { method: "POST", headers: { cookie: ownerCookie, ...headers } });
    }

    it("avoir : message anglais avec Accept-Language en, statut et corps inchangés", async () => {
      const res = await payLinkWith(await creditNoteId(), { "accept-language": "en" });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        statusCode: 400,
        error: "Bad Request",
        message: "A payment link is not available for a credit note.",
      });
    });

    it("avoir : cookie kessel_lang=en donne aussi l'anglais", async () => {
      const res = await payLinkWith(await creditNoteId(), { cookie: `${ownerCookie}; kessel_lang=en` });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { message: string }).message).toBe("A payment link is not available for a credit note.");
    });

    it("avoir : sans langue, le message français d'origine, sans clé", async () => {
      const res = await payLinkWith(await creditNoteId(), {});
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        statusCode: 400,
        error: "Bad Request",
        message: "Lien de paiement indisponible pour un avoir.",
      });
    });

    it("facture d'une autre organisation : même texte anglais qu'une facture inconnue (anti-énumération)", async () => {
      const foreign = await fetch(`${app.baseUrl}/api/invoices/${await issuedInvoice()}/pay-link`, {
        method: "POST",
        headers: { cookie: outsiderCookie, "accept-language": "en" },
      });
      const unknown = await fetch(`${app.baseUrl}/api/invoices/${randomUUID()}/pay-link`, {
        method: "POST",
        headers: { cookie: ownerCookie, "accept-language": "en" },
      });
      expect(foreign.status).toBe(404);
      expect(unknown.status).toBe(404);
      const [foreignBody, unknownBody] = [await foreign.json(), await unknown.json()];
      expect(foreignBody).toEqual(unknownBody);
      expect((foreignBody as { message: string }).message).toBe("Invoice not found in the organisation.");

      // Français : l'apostrophe traverse le formateur du catalogue sans altération, avec ou sans en-tête.
      const french = await fetch(`${app.baseUrl}/api/invoices/${randomUUID()}/pay-link`, {
        method: "POST",
        headers: { cookie: ownerCookie, "accept-language": "fr-FR,fr;q=0.9" },
      });
      expect(french.status).toBe(404);
      expect(await french.json()).toEqual({
        statusCode: 404,
        error: "Not Found",
        message: "Facture introuvable dans l'organisation.",
      });
    });
  });

  describe("D-05 rotation et liens hérités", () => {
    it("après rotation, le même lien est ré-affiché sans réécrire l'empreinte", async () => {
      const id = await issuedInvoice();
      const first = await payLink(id);
      const [before] = await payments(id);

      process.env.PAYMENT_LINK_SECRET = SECRET_B;
      process.env.PAYMENT_LINK_KID = "v2";
      process.env.PAYMENT_LINK_SECRET_PREVIOUS = `v1:${SECRET_A}`;

      expect((await publicGet(first.paymentToken)).status).toBe(200);
      const again = await payLink(id);
      expect(again.url).toBe(first.url);
      const [after] = await payments(id);
      expect(after.paymentTokenHash).toBe(before.paymentTokenHash);

      const regenerated = await regenerate(id);
      expect(regenerated.url).not.toBe(first.url);
      const rows = await payments(id);
      expect(rows[rows.length - 1].tokenKid).toBe("v2");
    });

    it("ré-affiche un lien hérité (tokenKid NULL) sans écrire", async () => {
      const id = await issuedInvoice();
      const paymentId = randomUUID();
      const token = derivePaymentToken(process.env.BETTER_AUTH_SECRET as string, paymentId);
      const piId = `pi_legacy_${Date.now()}`;
      await app.basePrisma.payment.create({
        data: {
          id: paymentId,
          orgId,
          invoiceId: id,
          kind: "INVOICE",
          status: "PENDING",
          amountCents: 12000,
          currency: "EUR",
          stripePaymentIntentId: piId,
          paymentTokenHash: hashPaymentToken(token),
          tokenKid: null,
          tokenExpiresAt: new Date(Date.now() + TTL_DAYS * MS_PER_DAY),
        },
      });
      const link = await payLink(id);
      expect(link.paymentToken).toBe(token);
      expect(await payments(id)).toHaveLength(1);
    });
  });
});
