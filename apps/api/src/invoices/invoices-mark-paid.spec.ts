import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { parisToday } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// e2e D-13 (G6) — marquer payée hors Stripe, owner-only, irréversible, sur Postgres RÉEL.
// Prouve : garde owner (membre réel 403, anonyme 401), IDOR cross-org 404, refus avoir / DRAFT / déjà
// payée / avoirée, bornes de paidAt (Paris), annulation des PaymentIntents en attente, webhook tardif
// sans effet, CA encaissé au mois du paidAt, pay-link ttcTotal <= 0 -> 400, read-models
// (hasBudgetLines, paymentMethod).

const WEBHOOK_SECRET = "whsec_test_secret_kessel_mark_paid";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_DAY = 86_400_000;
const REVENUE_LOOKBACK_DAYS = 40; // > 31 j : toujours un mois civil distinct du mois courant

// Une ligne libre : HT 100, TVA 20 % -> TTC 120.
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

function shiftDay(day: string, deltaDays: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + deltaDays * MS_PER_DAY).toISOString().slice(0, 10);
}

describe("e2e D-13 — marquer payée hors Stripe (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let stripeInstance: Stripe;
  let ownerCookie: string;
  let memberCookie: string;
  let outsiderCookie: string;
  let orgId: string;
  let clientId: string;
  const cancelCalls: string[] = [];
  // D-21 : statut du PaymentIntent par id (défaut annulable) et ids dont retrieve échoue.
  const piStatus = new Map<string, string>();
  const retrieveFailures = new Set<string>();
  // CR-01 : ids dont retrieve échoue avec une erreur Stripe resource_missing (PaymentIntent inexistant).
  const retrieveMissing = new Set<string>();
  // IN-03 : ids dont retrieve échoue avec une erreur Stripe portant ce code.
  const retrieveCodes = new Map<string, string>();
  // WR-01 : effet de bord exécuté une fois pendant retrieve (simule une course avant le verrou).
  const retrieveHooks = new Map<string, () => Promise<void>>();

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

  async function createDraft(cookie = ownerCookie): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function issuedInvoice(): Promise<string> {
    const id = await createDraft();
    const res = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(res.status).toBe(201);
    return id;
  }

  function markPaid(id: string, body: unknown, cookie: string | null = ownerCookie): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${id}/mark-paid`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
  }

  function payLink(id: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${id}/pay-link`, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
  }

  async function sendSucceeded(paymentIntentId: string): Promise<Response> {
    const payload = JSON.stringify({
      id: `evt_mp_d21_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      type: "payment_intent.succeeded",
      data: {
        object: { id: paymentIntentId, object: "payment_intent", status: "succeeded", metadata: { orgId } },
      },
    });
    const header = stripeInstance.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    return fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
  }

  async function reload(id: string) {
    return app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
  }

  beforeAll(async () => {
    stripeInstance = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
    const stripeStub = {
      paymentIntents: {
        create: async () => {
          const id = `pi_mp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          return { id, client_secret: `${id}_secret` };
        },
        retrieve: async (id: string) => {
          if (retrieveFailures.has(id)) throw new Error(`stripe boom sk_test_leak ${id}`);
          const code = retrieveCodes.get(id);
          if (code) throw Object.assign(new Error(`stripe boom sk_test_leak ${id}`), { code });
          if (retrieveMissing.has(id)) {
            throw Object.assign(new Error(`No such payment_intent: ${id} sk_test_leak`), {
              type: "StripeInvalidRequestError",
              code: "resource_missing",
            });
          }
          const hook = retrieveHooks.get(id);
          if (hook) {
            retrieveHooks.delete(id);
            await hook();
          }
          return {
            id,
            client_secret: `${id}_secret`,
            status: piStatus.get(id) ?? "requires_payment_method",
          };
        },
        cancel: async (id: string) => {
          cancelCalls.push(id);
          return { id, status: "canceled" };
        },
      },
      webhooks: stripeInstance.webhooks,
    };
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripeStub });

    const owner = await signup(app, "mp-owner");
    ownerCookie = owner.cookie;
    orgId = await createOrgFor(ownerCookie, "MarkPaidOrg");
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);

    const member = await signup(app, "mp-member");
    await addMember(app, ownerCookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);
    memberCookie = member.cookie;

    const outsider = await signup(app, "mp-outsider");
    await createOrgFor(outsider.cookie, "OutsiderOrg");
    outsiderCookie = outsider.cookie;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("droits (T-07-21, T-07-22)", () => {
    it("member réel -> 403 et la facture reste ISSUED", async () => {
      const id = await issuedInvoice();
      expect((await markPaid(id, { method: "TRANSFER" }, memberCookie)).status).toBe(403);
      expect((await reload(id)).status).toBe("ISSUED");
    });

    it("anonyme -> 401", async () => {
      const id = await issuedInvoice();
      expect((await markPaid(id, { method: "TRANSFER" }, null)).status).toBe(401);
    });

    it("facture d'une autre org -> 404, sans modification", async () => {
      const id = await issuedInvoice();
      expect((await markPaid(id, { method: "TRANSFER" }, outsiderCookie)).status).toBe(404);
      expect((await reload(id)).status).toBe("ISSUED");
    });

    it("id non UUID -> 404", async () => {
      expect((await markPaid("pas-un-uuid", { method: "TRANSFER" })).status).toBe(404);
    });
  });

  describe("nominal", () => {
    it("owner { method } -> 200, PAID, paidAt = minuit UTC du jour Paris, paymentMethod TRANSFER", async () => {
      const id = await issuedInvoice();
      const res = await markPaid(id, { method: "TRANSFER" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { id: string; status: string };
      expect(body.id).toBe(id);
      expect(body.status).toBe("PAID");

      const row = await reload(id);
      expect(row.status).toBe("PAID");
      expect(row.paymentMethod).toBe("TRANSFER");
      expect(row.paidAt?.toISOString()).toBe(`${parisToday(new Date())}T00:00:00.000Z`);
    });

    it("owner { paidAt: jour d'émission, method: CHECK } -> 200, paidAt stocké à minuit UTC de ce jour", async () => {
      const id = await issuedInvoice();
      const issueDay = parisToday((await reload(id)).issuedAt!);
      const res = await markPaid(id, { paidAt: `${issueDay}T00:00:00.000Z`, method: "CHECK" });
      expect(res.status).toBe(200);
      const row = await reload(id);
      expect(row.paidAt?.toISOString()).toBe(`${issueDay}T00:00:00.000Z`);
      expect(row.paymentMethod).toBe("CHECK");
    });
  });

  describe("validation et refus (T-07-24, T-07-25)", () => {
    it("paidAt futur -> 400", async () => {
      const id = await issuedInvoice();
      const tomorrow = shiftDay(parisToday(new Date()), 1);
      expect((await markPaid(id, { paidAt: `${tomorrow}T00:00:00.000Z`, method: "TRANSFER" })).status).toBe(400);
      expect((await reload(id)).status).toBe("ISSUED");
    });

    it("paidAt la veille de l'émission -> 400", async () => {
      const id = await issuedInvoice();
      const issueDay = parisToday((await reload(id)).issuedAt!);
      const before = shiftDay(issueDay, -1);
      expect((await markPaid(id, { paidAt: `${before}T00:00:00.000Z`, method: "TRANSFER" })).status).toBe(400);
      expect((await reload(id)).status).toBe("ISSUED");
    });

    it("paidAt non ISO -> 400", async () => {
      const id = await issuedInvoice();
      expect((await markPaid(id, { paidAt: "hier", method: "TRANSFER" })).status).toBe(400);
    });

    it("method hors enum -> 400 ; method absent -> 400", async () => {
      const id = await issuedInvoice();
      expect((await markPaid(id, { method: "CASH" })).status).toBe(400);
      expect((await markPaid(id, {})).status).toBe(400);
      expect((await reload(id)).status).toBe("ISSUED");
    });

    it("avoir (CREDIT_NOTE) -> 400, inchangé", async () => {
      const id = await issuedInvoice();
      const cnRes = await fetch(`${app.baseUrl}/api/invoices/${id}/credit-note`, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(cnRes.status).toBe(201);
      const cn = (await cnRes.json()) as { id: string };
      expect((await markPaid(cn.id, { method: "TRANSFER" })).status).toBe(400);
      expect((await reload(cn.id)).status).toBe("ISSUED");
    });

    it("facture DRAFT -> 400, inchangée", async () => {
      const id = await createDraft();
      expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(400);
      const row = await reload(id);
      expect(row.status).toBe("DRAFT");
      expect(row.paidAt).toBeNull();
    });

    it("déjà PAID -> 409, paidAt et paymentMethod inchangés (irréversible, pas de seconde saisie)", async () => {
      const id = await issuedInvoice();
      expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(200);
      const first = await reload(id);
      expect((await markPaid(id, { method: "CHECK" })).status).toBe(409);
      const after = await reload(id);
      expect(after.paidAt?.toISOString()).toBe(first.paidAt?.toISOString());
      expect(after.paymentMethod).toBe("TRANSFER");
    });

    it("facture avoirée -> 409, reste ISSUED", async () => {
      const id = await issuedInvoice();
      const cnRes = await fetch(`${app.baseUrl}/api/invoices/${id}/credit-note`, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(cnRes.status).toBe(201);
      expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(409);
      const row = await reload(id);
      expect(row.status).toBe("ISSUED");
      expect(row.paidAt).toBeNull();
    });
  });

  describe("double encaissement (T-07-23)", () => {
    it("Payment PENDING lié : PaymentIntent annulé et Payment FAILED après mark-paid", async () => {
      const id = await issuedInvoice();
      expect((await payLink(id)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });

      expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(200);

      expect(cancelCalls).toContain(payment.stripePaymentIntentId);
      const after = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(after.status).toBe("FAILED");
    });

    it("payment_intent.succeeded tardif : facture reste PAID, paidAt et paymentMethod inchangés", async () => {
      const id = await issuedInvoice();
      expect((await payLink(id)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });
      expect((await markPaid(id, { method: "OTHER" })).status).toBe(200);
      const before = await reload(id);

      const warnSpy = vi.spyOn(Logger.prototype, "warn");
      const payload = JSON.stringify({
        id: `evt_mp_late_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        type: "payment_intent.succeeded",
        data: {
          object: {
            id: payment.stripePaymentIntentId,
            object: "payment_intent",
            status: "succeeded",
            metadata: { orgId },
          },
        },
      });
      const header = stripeInstance.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
      try {
        const res = await fetch(`${app.baseUrl}/api/webhooks/stripe`, {
          method: "POST",
          headers: { "content-type": "application/json", "stripe-signature": header },
          body: payload,
        });
        expect(res.status).toBe(200);
        const logs = warnSpy.mock.calls.map((c) => String(c[0])).join(" | ");
        expect(logs).toContain("remboursement à vérifier");
        expect(logs).toContain(id);
        expect(logs).not.toContain(payment.stripePaymentIntentId);
      } finally {
        warnSpy.mockRestore();
      }

      const after = await reload(id);
      expect(after.status).toBe("PAID");
      expect(after.paidAt?.toISOString()).toBe(before.paidAt?.toISOString());
      expect(after.paymentMethod).toBe("OTHER");
    });
  });

  describe("paiement carte reçu ou en cours (D-21)", () => {
    it("D-21 : Payment PAID -> 409, facture reste ISSUED sans paymentMethod", async () => {
      const id = await issuedInvoice();
      expect((await payLink(id)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });
      await app.basePrisma.payment.update({ where: { id: payment.id }, data: { status: "PAID" } });

      expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(409);
      const row = await reload(id);
      expect(row.status).toBe("ISSUED");
      expect(row.paidAt).toBeNull();
      expect(row.paymentMethod).toBeNull();
    });

    for (const status of ["succeeded", "processing"]) {
      it(`D-21 : PaymentIntent ${status} -> 409, rien n'est annulé`, async () => {
        const id = await issuedInvoice();
        expect((await payLink(id)).status).toBe(201);
        const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });
        piStatus.set(payment.stripePaymentIntentId, status);

        expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(409);
        expect((await reload(id)).status).toBe("ISSUED");
        expect(cancelCalls).not.toContain(payment.stripePaymentIntentId);
        const after = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
        expect(after.status).toBe("PENDING");
      });
    }

    it("D-21 : erreur Stripe à la vérification -> 409 prudent sans fuite (réponse ni logs)", async () => {
      const id = await issuedInvoice();
      expect((await payLink(id)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });
      retrieveFailures.add(payment.stripePaymentIntentId);
      const warnSpy = vi.spyOn(Logger.prototype, "warn");
      try {
        const res = await markPaid(id, { method: "TRANSFER" });
        expect(res.status).toBe(409);
        const text = await res.text();
        const logs = warnSpy.mock.calls.map((c) => String(c[0])).join(" | ");
        for (const leak of ["stripe boom", "sk_test_leak", payment.stripePaymentIntentId]) {
          expect(text).not.toContain(leak);
          expect(logs).not.toContain(leak);
        }
        expect((await reload(id)).status).toBe("ISSUED");
      } finally {
        warnSpy.mockRestore();
        retrieveFailures.delete(payment.stripePaymentIntentId);
      }
    });

    it("IN-03 : erreur Stripe -> log avec facture et code uniquement", async () => {
      const id = await issuedInvoice();
      expect((await payLink(id)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });
      retrieveCodes.set(payment.stripePaymentIntentId, "rate_limit");
      const warnSpy = vi.spyOn(Logger.prototype, "warn");
      try {
        expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(409);
        const logs = warnSpy.mock.calls.map((c) => String(c[0])).join(" | ");
        expect(logs).toContain(id);
        expect(logs).toContain("rate_limit");
        for (const leak of ["stripe boom", "sk_test_leak", payment.stripePaymentIntentId]) {
          expect(logs).not.toContain(leak);
        }
      } finally {
        warnSpy.mockRestore();
        retrieveCodes.delete(payment.stripePaymentIntentId);
      }
    });

    it("CR-01 : PaymentIntent resource_missing -> pas de 409, marquage manuel accepté", async () => {
      const id = await issuedInvoice();
      expect((await payLink(id)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });
      retrieveMissing.add(payment.stripePaymentIntentId);
      try {
        expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(200);
        expect((await reload(id)).status).toBe("PAID");
      } finally {
        retrieveMissing.delete(payment.stripePaymentIntentId);
      }
    });

    it("WR-01 : nouveau Payment PENDING apparu entre le pré-contrôle et le verrou -> 409", async () => {
      const id = await issuedInvoice();
      expect((await payLink(id)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });
      retrieveHooks.set(payment.stripePaymentIntentId, async () => {
        await app.basePrisma.payment.create({
          data: {
            orgId: payment.orgId,
            projectId: payment.projectId,
            invoiceId: id,
            stripePaymentIntentId: `pi_mp_race_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            amountCents: payment.amountCents,
            status: "PENDING",
          },
        });
      });
      try {
        expect((await markPaid(id, { method: "TRANSFER" })).status).toBe(409);
        expect((await reload(id)).status).toBe("ISSUED");
      } finally {
        retrieveHooks.delete(payment.stripePaymentIntentId);
      }
    });

    it("D-21 : pas de warn « remboursement à vérifier » sur facture payée par Stripe (event rejoué)", async () => {
      const id = await issuedInvoice();
      expect((await payLink(id)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: id } });
      const warnSpy = vi.spyOn(Logger.prototype, "warn");
      try {
        expect((await sendSucceeded(payment.stripePaymentIntentId)).status).toBe(200);
        expect((await reload(id)).status).toBe("PAID");
        expect((await sendSucceeded(payment.stripePaymentIntentId)).status).toBe(200);
        const logs = warnSpy.mock.calls.map((c) => String(c[0])).join(" | ");
        expect(logs).not.toContain("remboursement à vérifier");
      } finally {
        warnSpy.mockRestore();
      }
    });
  });

  describe("CA encaissé (PROFIT-02)", () => {
    it("la facture compte dans l'encaissé du mois du paidAt saisi", async () => {
      const id = await issuedInvoice();
      const day = parisToday(new Date(Date.now() - REVENUE_LOOKBACK_DAYS * MS_PER_DAY));
      await app.basePrisma.invoice.update({
        where: { id },
        data: { issuedAt: new Date(`${day}T00:00:00.000Z`) },
      });
      expect((await markPaid(id, { paidAt: `${day}T00:00:00.000Z`, method: "TRANSFER" })).status).toBe(200);

      const month = day.slice(0, 7);
      const res = await fetch(
        `${app.baseUrl}/api/profitability/revenue?from=${month}-01&to=${parisToday(new Date())}`,
        { headers: { cookie: ownerCookie } },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { points: { month: string; collected: string }[] };
      const point = body.points.find((p) => p.month === month);
      expect(point?.collected).toBe("100.00");
    });
  });

  describe("pay-link facture nette nulle (D-11, Pitfall 6)", () => {
    it("ttcTotal = 0.00 -> 400", async () => {
      const id = await issuedInvoice();
      await app.basePrisma.invoice.update({ where: { id }, data: { ttcTotal: "0.00" } });
      const res = await payLink(id);
      expect(res.status).toBe(400);
      expect(await app.basePrisma.payment.count({ where: { invoiceId: id } })).toBe(0);
    });
  });

  describe("read-models (D-09, D-13)", () => {
    interface ListItem {
      id: string;
      docType: string;
      hasBudgetLines: boolean;
    }

    async function listInvoices(): Promise<ListItem[]> {
      const res = await fetch(`${app.baseUrl}/api/invoices`, { headers: { cookie: ownerCookie } });
      expect(res.status).toBe(200);
      return (await res.json()) as ListItem[];
    }

    async function detail(id: string): Promise<{ paymentMethod: string | null }> {
      const res = await fetch(`${app.baseUrl}/api/invoices/${id}`, { headers: { cookie: ownerCookie } });
      expect(res.status).toBe(200);
      return (await res.json()) as { paymentMethod: string | null };
    }

    it("GET /api/invoices : hasBudgetLines true avec une ligne BUDGET, false sinon, true sur son avoir", async () => {
      const freeId = await createDraft();
      const budgetId = await createDraft();
      await app.basePrisma.invoiceLine.create({
        data: {
          invoiceId: budgetId,
          sourceType: "BUDGET",
          description: "Budget forfaitaire",
          quantity: "1",
          unitPrice: "300",
          vatRate: "0.2",
          position: 5,
        },
      });
      expect(
        (await fetch(`${app.baseUrl}/api/invoices/${budgetId}/issue`, {
          method: "POST",
          headers: { cookie: ownerCookie },
        })).status,
      ).toBe(201);
      const cnRes = await fetch(`${app.baseUrl}/api/invoices/${budgetId}/credit-note`, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(cnRes.status).toBe(201);
      const cn = (await cnRes.json()) as { id: string };

      const items = await listInvoices();
      const byId = new Map(items.map((i) => [i.id, i]));
      expect(byId.get(freeId)?.hasBudgetLines).toBe(false);
      expect(byId.get(budgetId)?.hasBudgetLines).toBe(true);
      // Les lignes miroir d'un avoir sont BUDGET : le filtrage docType est fait côté web (findBudgetInvoice).
      expect(byId.get(cn.id)?.docType).toBe("CREDIT_NOTE");
      expect(byId.get(cn.id)?.hasBudgetLines).toBe(true);
    });

    it("GET /api/invoices/:id : paymentMethod TRANSFER après mark-paid, null avant et via webhook Stripe", async () => {
      const manualId = await issuedInvoice();
      expect((await detail(manualId)).paymentMethod).toBeNull();
      const res = await markPaid(manualId, { method: "TRANSFER" });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { paymentMethod: string | null }).paymentMethod).toBe("TRANSFER");
      expect((await detail(manualId)).paymentMethod).toBe("TRANSFER");

      const stripeId = await issuedInvoice();
      expect((await payLink(stripeId)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: stripeId } });
      const payload = JSON.stringify({
        id: `evt_mp_paid_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        type: "payment_intent.succeeded",
        data: {
          object: {
            id: payment.stripePaymentIntentId,
            object: "payment_intent",
            status: "succeeded",
            metadata: { orgId },
          },
        },
      });
      const header = stripeInstance.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
      const hook = await fetch(`${app.baseUrl}/api/webhooks/stripe`, {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": header },
        body: payload,
      });
      expect(hook.status).toBe(200);
      expect((await reload(stripeId)).status).toBe("PAID");
      expect((await detail(stripeId)).paymentMethod).toBeNull();
    });
  });
});
