import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { MAX_DEPOSIT_REFS } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { formatMailMoney } from "../mail/templates/mail-helpers";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e DEP-01 / DEP-02 (D-04, D-07, D-09, D-10, D-11, D-19, D-20, D-21, D-22, D-23) — parcours HTTP de l'acompte au
// solde : acompte encaissé par webhook, acomptes proposés, solde créé avec reprise, émission, lien de paiement et
// relance sur le net à payer, avoir puis nouvelle facture. Postgres RÉEL, webhook signé HMAC local, FakeMailer.

const WEBHOOK_SECRET = "whsec_test_secret_kessel_balance_flow";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

const CREATE_ORG = "/api/auth/organization/create";
const DEPOSIT_CENTS = 120000; // 1200.00 TTC, soit 1000.00 HT à 20 %
const PAST_DUE_DATE = "2020-01-01T00:00:00.000Z";
const DEPOSIT_REFS_OVER_LIMIT = MAX_DEPOSIT_REFS + 1;
// Corps du refus du service (traduit), distinct de l'erreur de validation du DTO : il ne doit jamais sortir pour une borne.
const SERVICE_REFS_REFUSAL = /Références d'acompte invalides|Invalid deposit references/;
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000000";

interface Scenario {
  orgId: string;
  ownerCookie: string;
  projectId: string;
  clientOrgId: string;
  contactEmail: string;
  ownerEmail: string;
}

interface InvoiceBody {
  id: string;
  status: string;
  invoiceNumber: string | null;
  htTotal: string | null;
  vatTotal: string | null;
  ttcTotal: string | null;
  paidAt: string | null;
  priorInvoiceRefs?: { number: string; issuedAt: string }[];
  lines: { description: string; sourceType: string; quantity: string; unitPrice: string }[];
}

interface DetailBody extends InvoiceBody {
  isDeposit: boolean;
  collectedAt: string | null;
  collectedAmountTtc: string | null;
  roundingGapCents: number | null;
  citedBy: { id: string; invoiceNumber: string | null }[];
  autoEmail: { status: string; at: string | null } | null;
}

interface ListItem {
  id: string;
  isDeposit: boolean;
  overdue: boolean;
}

interface AvailableDeposit {
  ref: { kind: string; id: string };
  invoiceNumber: string | null;
  collectedAmountTtc: string;
  remainingHt: string;
}

describe("e2e parcours acompte vers solde : lecture, reprise, net à payer, avoir (real Postgres)", () => {
  let app: TestApp;
  let stripe: Stripe;

  const rnd = (): string => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  async function createOrg(cookie: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${rnd()}` }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, cookie, id);
    return id;
  }

  // Org réelle, client, contact, deal, projet signé dont le budget tient en une ligne à 20 %.
  async function scenario(label: string, budgetHt = "3000.00"): Promise<Scenario> {
    const owner = await signup(app, `${label}-owner`);
    const orgId = await createOrg(owner.cookie, label);
    await seedIssuableIdentity(app, orgId);
    const clientOrgId = await createIssuableClient(app, orgId);
    const contactEmail = `contact+${rnd()}@client.test`;
    const contact = await app.basePrisma.contact.create({
      data: { orgId, name: "Client", email: contactEmail, clientOrgId },
    });
    const deal = await app.basePrisma.deal.create({
      data: { orgId, contactId: contact.id, title: "Deal flux", clientOrgId },
    });
    const proposal = await app.basePrisma.proposal.create({
      data: { orgId, dealId: deal.id, title: "Devis flux", bodyJson: DOC },
    });
    const ttc = (Number(budgetHt) * 1.2).toFixed(2);
    const project = await app.basePrisma.project.create({
      data: {
        orgId,
        dealId: deal.id,
        proposalId: proposal.id,
        title: "Refonte du site",
        budgetSnapshot: {
          total: budgetHt,
          ttcTotal: ttc,
          currency: "EUR",
          signedAt: new Date().toISOString(),
          lines: [{ label: "Prestation", qty: "1", unitPrice: budgetHt, lineTotal: budgetHt, vatRate: "0.2" }],
        },
      },
    });
    return { orgId, ownerCookie: owner.cookie, projectId: project.id, clientOrgId, contactEmail, ownerEmail: owner.email };
  }

  async function webhook(piId: string, orgId: string, created = Math.floor(Date.now() / 1000)): Promise<Response> {
    const payload = JSON.stringify({
      id: `evt_flow_${rnd()}`,
      type: "payment_intent.succeeded",
      created,
      data: { object: { id: piId, object: "payment_intent", status: "succeeded", metadata: { orgId } } },
    });
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    return fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
  }

  // Acompte encaissé par webhook : retourne la facture d'acompte (PAID si l'identité est complète).
  async function collectDeposit(sc: Scenario, amountCents = DEPOSIT_CENTS, created?: number) {
    const piId = `pi_flow_${rnd()}`;
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId: sc.orgId,
        projectId: sc.projectId,
        stripePaymentIntentId: piId,
        kind: "DEPOSIT",
        status: "PENDING",
        amountCents,
        currency: "EUR",
      },
    });
    expect((await webhook(piId, sc.orgId, created)).status).toBe(200);
    return app.basePrisma.invoice.findFirstOrThrow({ where: { depositPaymentId: payment.id } });
  }

  const send = (cookie: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const get = (cookie: string, path: string): Promise<Response> => send(cookie, "GET", path);
  const post = (cookie: string, path: string, body?: unknown): Promise<Response> => send(cookie, "POST", path, body);
  const patch = (cookie: string, path: string, body?: unknown): Promise<Response> => send(cookie, "PATCH", path, body);

  async function detail(sc: Scenario, id: string): Promise<DetailBody> {
    const res = await get(sc.ownerCookie, `/api/invoices/${id}`);
    expect(res.status).toBe(200);
    return (await res.json()) as DetailBody;
  }

  async function availableDeposits(cookie: string, projectId: string): Promise<AvailableDeposit[]> {
    const res = await get(cookie, `/api/invoices/available-deposits?projectId=${projectId}`);
    expect(res.status).toBe(200);
    return (await res.json()) as AvailableDeposit[];
  }

  // Solde du budget avec reprise des acomptes donnés ; échéance passée optionnelle pour tester la relance.
  async function createBalance(
    sc: Scenario,
    depositIds: string[],
    extra: Record<string, unknown> = {},
  ): Promise<Response> {
    return post(sc.ownerCookie, "/api/invoices", {
      projectId: sc.projectId,
      clientOrgId: sc.clientOrgId,
      budgetLines: true,
      depositRefs: depositIds.map((id) => ({ kind: "INVOICE", id })),
      ...extra,
    });
  }

  async function issuedBalance(sc: Scenario, depositIds: string[], extra: Record<string, unknown> = {}) {
    const created = await createBalance(sc, depositIds, extra);
    expect(created.status).toBe(201);
    const draft = (await created.json()) as InvoiceBody;
    const issued = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);
    expect(issued.status).toBe(201);
    return (await issued.json()) as InvoiceBody;
  }

  beforeAll(async () => {
    stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
    app = await bootTestApp({ disableThrottle: true });
  });

  afterAll(async () => {
    await app?.stop();
  });

  beforeEach(() => {
    app.fakeMailer.reset();
    app.fakeMailer.configured = true;
  });

  it("G-07-15 : acompte payé, identité complète mais surcharges de routage périmées, émis (FA) sans alerte et sans surcharge figée", async () => {
    const sc = await scenario("FlowStaleRouting");
    // Test seulement : écriture directe (hors validation de sauvegarde) d'un état hérité d'avant la validation,
    // des surcharges qui ne commencent plus par le SIREN de leur porteur.
    await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { routingAddress: "999999999_OLD" } });
    await app.basePrisma.clientOrg.update({
      where: { id: sc.clientOrgId, orgId: sc.orgId },
      data: { routingAddress: "111111111_OLD" },
    });

    const deposit = await collectDeposit(sc);

    expect(deposit.status).not.toBe("DRAFT");
    expect(deposit.invoiceNumber).toMatch(/^FA-\d{4}-\d{4}$/);
    expect((deposit.buyerSnapshot as { routingAddress: string | null }).routingAddress).toBeNull();
    expect((deposit.sellerSnapshot as { routingAddress: string | null }).routingAddress).toBeNull();
    expect(app.fakeMailer.sent.filter((m) => m.to === sc.ownerEmail.toLowerCase())).toHaveLength(0);
  });

  describe("lecture : liste et détail des factures (D-04, D-19, D-20, D-23)", () => {
    it("acompte webhook : isDeposit en liste, détail avec encaissé 1200.00, citedBy vide, envoi automatique SENT", async () => {
      const sc = await scenario("FlowRead");
      const created = Math.floor(Date.now() / 1000) - 3600;
      const deposit = await collectDeposit(sc, DEPOSIT_CENTS, created);

      const list = (await (await get(sc.ownerCookie, "/api/invoices")).json()) as ListItem[];
      expect(list.find((i) => i.id === deposit.id)?.isDeposit).toBe(true);

      const body = await detail(sc, deposit.id);
      expect(body.isDeposit).toBe(true);
      expect(body.collectedAmountTtc).toBe("1200.00");
      expect(body.collectedAt).toBe(new Date(created * 1000).toISOString());
      expect(body.roundingGapCents).toBeNull();
      expect(body.citedBy).toEqual([]);
      expect(body.autoEmail?.status).toBe("SENT");
      expect(body.autoEmail?.at).not.toBeNull();
    });

    it("facture ordinaire : isDeposit faux, aucun champ d'acompte renseigné", async () => {
      const sc = await scenario("FlowOrdinary");
      const created = await post(sc.ownerCookie, "/api/invoices", {
        clientOrgId: sc.clientOrgId,
        freeLines: [{ sourceType: "FREE", description: "Conseil", quantity: "1", unitPrice: "50", vatRate: 0.2, position: 0 }],
      });
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as InvoiceBody;

      const list = (await (await get(sc.ownerCookie, "/api/invoices")).json()) as ListItem[];
      expect(list.find((i) => i.id === id)?.isDeposit).toBe(false);
      const body = await detail(sc, id);
      expect(body.isDeposit).toBe(false);
      expect(body.collectedAt).toBeNull();
      expect(body.collectedAmountTtc).toBeNull();
      expect(body.roundingGapCents).toBeNull();
      expect(body.citedBy).toEqual([]);
      expect(body.autoEmail).toBeNull();
    });

    it("écart d'arrondi non nul : roundingGapCents exposé (D-23)", async () => {
      const sc = await scenario("FlowGap");
      const deposit = await collectDeposit(sc);
      const snapshot = deposit.depositSnapshot as { collectedAt: string; collectedCents: number };
      await app.basePrisma.invoice.update({
        where: { id: deposit.id },
        data: { depositSnapshot: { ...snapshot, gapCents: -1 } },
      });

      expect((await detail(sc, deposit.id)).roundingGapCents).toBe(-1);
    });

    it("acompte sans envoi : autoEmail reflète le statut persisté, null quand il est nul", async () => {
      const sc = await scenario("FlowNoMail");
      app.fakeMailer.configured = false;
      const deposit = await collectDeposit(sc);
      app.fakeMailer.configured = true;

      const body = await detail(sc, deposit.id);
      expect(body.autoEmail?.status).toBe("NO_SMTP");

      await app.basePrisma.invoice.update({
        where: { id: deposit.id },
        data: { depositEmailStatus: null, depositEmailAt: null },
      });
      expect((await detail(sc, deposit.id)).autoEmail).toBeNull();
    });
  });

  describe("GET /api/invoices/available-deposits (D-09, T-3-26)", () => {
    it("un acompte émis : une entrée, reste 1000.00 HT, TTC encaissé 1200.00, numéro de facture", async () => {
      const sc = await scenario("FlowAvail");
      const deposit = await collectDeposit(sc);

      const [only, ...rest] = await availableDeposits(sc.ownerCookie, sc.projectId);

      expect(rest).toEqual([]);
      expect(only.ref).toEqual({ kind: "INVOICE", id: deposit.id });
      expect(only.remainingHt).toBe("1000.00");
      expect(only.collectedAmountTtc).toBe("1200.00");
      expect(only.invoiceNumber).toMatch(/^FA-\d{4}-\d{4}$/);
    });

    it("projectId absent ou non UUID : 400", async () => {
      const sc = await scenario("FlowAvail400");

      expect((await get(sc.ownerCookie, "/api/invoices/available-deposits")).status).toBe(400);
      expect((await get(sc.ownerCookie, "/api/invoices/available-deposits?projectId=pas-un-uuid")).status).toBe(400);
    });

    it("projet d'une autre organisation : liste vide, jamais les acomptes de l'autre org (T-3-26)", async () => {
      const a = await scenario("FlowAvailA");
      await collectDeposit(a);
      const b = await scenario("FlowAvailB");

      expect(await availableDeposits(b.ownerCookie, a.projectId)).toEqual([]);
      expect(await availableDeposits(b.ownerCookie, UNKNOWN_UUID)).toEqual([]);
    });

    it("lecture ouverte à un membre, refusée sans session", async () => {
      const sc = await scenario("FlowAvailMember");
      await collectDeposit(sc);
      const member = await signup(app, "flow-avail-member");
      await addMember(app, sc.ownerCookie, sc.orgId, member.userId, "member");
      await setActive(app, member.cookie, sc.orgId);

      expect(await availableDeposits(member.cookie, sc.projectId)).toHaveLength(1);
      const anonymous = await fetch(`${app.baseUrl}/api/invoices/available-deposits?projectId=${sc.projectId}`);
      expect(anonymous.status).toBe(401);
    });
  });

  describe("solde avec reprise (D-07, D-10, D-20)", () => {
    it("création : ligne « Reprise acompte FA-… du … », émission HT 2000.00, TVA 400.00, TTC 2400.00, citedBy de l'acompte", async () => {
      const sc = await scenario("FlowBalance");
      const deposit = await collectDeposit(sc);

      const created = await createBalance(sc, [deposit.id]);
      expect(created.status).toBe(201);
      const draft = (await created.json()) as InvoiceBody;
      const reprise = draft.lines.find((l) => l.sourceType === "DEPOSIT");
      expect(reprise?.description).toMatch(/^Reprise acompte FA-\d{4}-\d{4} du /);

      const issued = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);
      expect(issued.status).toBe(201);
      const balance = (await issued.json()) as InvoiceBody;
      expect(Number(balance.htTotal)).toBe(2000);
      expect(Number(balance.vatTotal)).toBe(400);
      expect(Number(balance.ttcTotal)).toBe(2400);

      const cited = await detail(sc, deposit.id);
      expect(cited.citedBy).toEqual([{ id: balance.id, invoiceNumber: balance.invoiceNumber }]);
      expect(await availableDeposits(sc.ownerCookie, sc.projectId)).toEqual([]);
    });

    it("brouillon de solde : l'acompte cité figure déjà dans citedBy, sans numéro", async () => {
      const sc = await scenario("FlowCitedDraft");
      const deposit = await collectDeposit(sc);
      const draft = (await (await createBalance(sc, [deposit.id])).json()) as InvoiceBody;

      expect((await detail(sc, deposit.id)).citedBy).toEqual([{ id: draft.id, invoiceNumber: null }]);
    });

    it("pay-link du solde : Payment.amountCents 240000, le net à payer (D-10)", async () => {
      const sc = await scenario("FlowPayLink");
      const deposit = await collectDeposit(sc);
      const balance = await issuedBalance(sc, [deposit.id]);

      const res = await post(sc.ownerCookie, `/api/invoices/${balance.id}/pay-link`);

      expect(res.status).toBe(201);
      const payments = await app.basePrisma.payment.findMany({ where: { invoiceId: balance.id } });
      expect(payments).toHaveLength(1);
      expect(payments[0].amountCents).toBe(240000);
    });

    it("relance envoyée d'un solde en retard : même montant 2 400,00 et lien de paiement (D-10)", async () => {
      const sc = await scenario("FlowReminder");
      const deposit = await collectDeposit(sc);
      const balance = await issuedBalance(sc, [deposit.id], { dueDate: PAST_DUE_DATE });

      const res = await post(sc.ownerCookie, `/api/invoices/${balance.id}/reminder/send`, { to: sc.contactEmail });

      expect(res.status).toBe(201);
      const [mail] = app.fakeMailer.sent.filter((m) => m.meta?.kind === "reminder");
      expect(mail.text).toContain(formatMailMoney(240000, "fr"));
      expect(mail.text).toContain("/pay/");
      const payments = await app.basePrisma.payment.findMany({ where: { invoiceId: balance.id } });
      expect(payments.map((p) => p.amountCents)).toEqual([240000]);
    });
  });

  describe("solde couvert à 100 % (D-11)", () => {
    it("PAID à l'émission, pay-link 400, relance 400, jamais en retard même avec une échéance passée", async () => {
      const sc = await scenario("FlowCovered", "1000.00");
      const deposit = await collectDeposit(sc);
      const created = await createBalance(sc, [deposit.id], { dueDate: PAST_DUE_DATE });
      expect(created.status).toBe(201);
      const draft = (await created.json()) as InvoiceBody;

      const issued = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);

      expect(issued.status).toBe(201);
      const balance = (await issued.json()) as InvoiceBody;
      expect(balance.status).toBe("PAID");
      expect(Number(balance.ttcTotal)).toBe(0);
      expect(balance.paidAt).not.toBeNull();
      expect((await post(sc.ownerCookie, `/api/invoices/${balance.id}/pay-link`)).status).toBe(400);
      expect((await post(sc.ownerCookie, `/api/invoices/${balance.id}/reminder/send`, { to: sc.contactEmail })).status).toBe(400);
      expect((await post(sc.ownerCookie, `/api/invoices/${balance.id}/reminder`)).status).toBe(400);
      const list = (await (await get(sc.ownerCookie, "/api/invoices")).json()) as ListItem[];
      expect(list.find((i) => i.id === balance.id)?.overdue).toBe(false);
      expect(await app.basePrisma.payment.count({ where: { invoiceId: balance.id } })).toBe(0);
    });
  });

  describe("acompte en brouillon (D-22)", () => {
    it("émission du solde refusée tant qu'un acompte du projet est en brouillon : 409 DEPOSIT_DRAFT_PENDING, puis émission", async () => {
      const sc = await scenario("FlowDraftPending");
      const first = await collectDeposit(sc);
      const created = await createBalance(sc, [first.id]);
      expect(created.status).toBe(201);
      const draft = (await created.json()) as InvoiceBody;
      await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { siret: null } });
      const pending = await collectDeposit(sc, 12000);
      expect(pending.status).toBe("DRAFT");
      await seedIssuableIdentity(app, sc.orgId);

      const refused = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);

      expect(refused.status).toBe(409);
      const body = (await refused.json()) as { code: string; depositInvoiceId: string };
      expect(body.code).toBe("DEPOSIT_DRAFT_PENDING");
      expect(body.depositInvoiceId).toBe(pending.id);
      expect((await post(sc.ownerCookie, `/api/invoices/${pending.id}/issue`)).status).toBe(201);

      // CR-01 : l'acompte émis n'est pas dans la sélection du solde, qui ne s'émet plus sans le reprendre.
      const second = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);

      expect(second.status).toBe(409);
      const unselected = (await second.json()) as {
        code: string;
        undeducted: { ref: { kind: string; id: string }; invoiceNumber: string | null }[];
        depositRefs: { kind: string; id: string }[];
      };
      expect(unselected.code).toBe("DEPOSIT_AVAILABLE_UNSELECTED");
      const missing = unselected.undeducted.find((u) => u.ref.id === pending.id);
      expect(missing?.ref).toEqual({ kind: "INVOICE", id: pending.id });
      expect(missing?.invoiceNumber).not.toBeNull();
      expect(unselected.depositRefs).toEqual(
        expect.arrayContaining([
          { kind: "INVOICE", id: first.id },
          { kind: "INVOICE", id: pending.id },
        ]),
      );
      const reread = await app.basePrisma.invoice.findFirstOrThrow({ where: { id: draft.id } });
      expect(reread.status).toBe("DRAFT");
      expect(reread.invoiceNumber).toBeNull();

      // CR-01 option 1 : l'owner renvoie les depositRefs du 409 sur le brouillon existant, sans le recréer.
      const patched = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, { depositRefs: unselected.depositRefs });

      expect(patched.status).toBe(200);
      const patchedBody = (await patched.json()) as InvoiceBody;
      const reprises = patchedBody.lines.filter((l) => l.sourceType === "DEPOSIT");
      expect(reprises).toHaveLength(2);
      expect(reprises.every((l) => l.description.startsWith("Reprise acompte FA-"))).toBe(true);
      const issuedRes = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);
      expect(issuedRes.status).toBe(201);
      const balance = (await issuedRes.json()) as InvoiceBody;
      expect(Number(balance.htTotal)).toBe(1900);
      expect(Number(balance.vatTotal)).toBe(380);
      expect(Number(balance.ttcTotal)).toBe(2280);
      const firstNumber = (await detail(sc, first.id)).invoiceNumber;
      const pendingNumber = (await detail(sc, pending.id)).invoiceNumber;
      const cited = (balance.priorInvoiceRefs ?? []).map((r) => r.number);
      expect(cited).toHaveLength(2);
      expect(cited).toEqual(expect.arrayContaining([firstNumber, pendingNumber]));
      expect(await availableDeposits(sc.ownerCookie, sc.projectId)).toEqual([]);
    });

    it("CR-01 : acompte en brouillon, solde créé sans reprise, acompte émis : émission du solde refusée sans numéro", async () => {
      const sc = await scenario("FlowCr01");
      await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { siret: null } });
      const deposit = await collectDeposit(sc);
      expect(deposit.status).toBe("DRAFT");
      await seedIssuableIdentity(app, sc.orgId);
      const created = await createBalance(sc, []);
      expect(created.status).toBe(201);
      const balance = (await created.json()) as InvoiceBody;
      expect(balance.lines.some((l) => l.sourceType === "DEPOSIT")).toBe(false);

      const blocked = await post(sc.ownerCookie, `/api/invoices/${balance.id}/issue`);
      expect(blocked.status).toBe(409);
      expect(((await blocked.json()) as { code: string }).code).toBe("DEPOSIT_DRAFT_PENDING");
      expect((await post(sc.ownerCookie, `/api/invoices/${deposit.id}/issue`)).status).toBe(201);
      const counterBefore = await app.basePrisma.invoiceCounter.findFirst({ where: { orgId: sc.orgId, series: "FA" } });

      const refused = await post(sc.ownerCookie, `/api/invoices/${balance.id}/issue`);

      expect(refused.status).toBe(409);
      const refusedBody = (await refused.json()) as { code: string; depositRefs: { kind: string; id: string }[] };
      expect(refusedBody.code).toBe("DEPOSIT_AVAILABLE_UNSELECTED");
      const counterAfter = await app.basePrisma.invoiceCounter.findFirst({ where: { orgId: sc.orgId, series: "FA" } });
      expect(counterAfter?.last).toBe(counterBefore?.last);
      const reread = await app.basePrisma.invoice.findFirstOrThrow({ where: { id: balance.id } });
      expect(reread.status).toBe("DRAFT");
      expect(reread.invoiceNumber).toBeNull();

      // Résolution sur le brouillon existant : PATCH des depositRefs du 409, puis émission avec reprise.
      const patched = await patch(sc.ownerCookie, `/api/invoices/${balance.id}`, { depositRefs: refusedBody.depositRefs });

      expect(patched.status).toBe(200);
      const issuedRes = await post(sc.ownerCookie, `/api/invoices/${balance.id}/issue`);
      expect(issuedRes.status).toBe(201);
      const issued = (await issuedRes.json()) as InvoiceBody;
      expect(Number(issued.htTotal)).toBe(2000);
      expect(Number(issued.vatTotal)).toBe(400);
      expect(Number(issued.ttcTotal)).toBe(2400);
      const depositNumber = (await detail(sc, deposit.id)).invoiceNumber as string;
      const reprise = issued.lines.find((l) => l.sourceType === "DEPOSIT");
      expect(reprise?.description).toContain(depositNumber);
    });
  });

  describe("avoir et nouvelle reprise (D-21)", () => {
    it("avoir sur l'acompte cité : 409 DEPOSIT_CITED", async () => {
      const sc = await scenario("FlowCitedCredit");
      const deposit = await collectDeposit(sc);
      await issuedBalance(sc, [deposit.id]);

      const res = await post(sc.ownerCookie, `/api/invoices/${deposit.id}/credit-note`);

      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("DEPOSIT_CITED");
    });

    it("avoir sur le solde : l'acompte est de nouveau listé, une nouvelle facture le reprend", async () => {
      const sc = await scenario("FlowCreditBalance");
      const deposit = await collectDeposit(sc);
      const balance = await issuedBalance(sc, [deposit.id]);
      expect(await availableDeposits(sc.ownerCookie, sc.projectId)).toEqual([]);

      const credit = await post(sc.ownerCookie, `/api/invoices/${balance.id}/credit-note`);
      expect(credit.status).toBe(201);

      const [again] = await availableDeposits(sc.ownerCookie, sc.projectId);
      expect(again.ref.id).toBe(deposit.id);
      expect(again.remainingHt).toBe("1000.00");
      const created = await createBalance(sc, [deposit.id]);
      expect(created.status).toBe(201);
      const next = (await created.json()) as InvoiceBody;
      expect(next.lines.some((l) => l.sourceType === "DEPOSIT" && /^Reprise acompte FA-/.test(l.description))).toBe(true);
    });
  });

  describe("validation de depositRefs et lignes libres (T-3-20, T-3-18)", () => {
    it("51 références : 400 de la validation du DTO (une seule borne, 03 IN-03 IN-05), pas le refus du service", async () => {
      const sc = await scenario("FlowRefsMax");
      const refs = Array.from({ length: DEPOSIT_REFS_OVER_LIMIT }, () => ({ kind: "INVOICE", id: UNKNOWN_UUID }));

      const res = await post(sc.ownerCookie, "/api/invoices", { projectId: sc.projectId, depositRefs: refs });

      expect(res.status).toBe(400);
      const body = JSON.stringify(await res.json());
      expect(body).not.toMatch(SERVICE_REFS_REFUSAL);
      expect(await app.basePrisma.invoice.count({ where: { orgId: sc.orgId } })).toBe(0);
    });

    it("PATCH de 51 références : 400 de la validation du DTO, brouillon inchangé", async () => {
      const sc = await scenario("FlowRefsMaxPatch");
      const draft = (await (await createBalance(sc, [])).json()) as InvoiceBody;
      const refs = Array.from({ length: DEPOSIT_REFS_OVER_LIMIT }, () => ({ kind: "INVOICE", id: UNKNOWN_UUID }));

      const res = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, { depositRefs: refs });

      expect(res.status).toBe(400);
      const body = JSON.stringify(await res.json());
      expect(body).not.toMatch(SERVICE_REFS_REFUSAL);
    });

    it("PATCH depositRefs null (03 IN-04) : 400, la sélection et la ligne de reprise restent", async () => {
      const sc = await scenario("FlowRefsNullPatch");
      const deposit = await collectDeposit(sc);
      const created = await createBalance(sc, [deposit.id]);
      expect(created.status).toBe(201);
      const draft = (await created.json()) as InvoiceBody;
      expect(draft.lines.some((l) => l.sourceType === "DEPOSIT")).toBe(true);

      const res = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, { depositRefs: null });

      expect(res.status).toBe(400);
      const stored = await app.basePrisma.invoice.findFirstOrThrow({ where: { id: draft.id } });
      expect(stored.depositSelection).toEqual([{ kind: "INVOICE", id: deposit.id }]);
      expect((await detail(sc, draft.id)).lines.some((l) => l.sourceType === "DEPOSIT")).toBe(true);
    });

    it("PATCH depositRefs [] efface la sélection, PATCH sans depositRefs la laisse (inchangé)", async () => {
      const sc = await scenario("FlowRefsClearPatch");
      const deposit = await collectDeposit(sc);
      const draft = (await (await createBalance(sc, [deposit.id])).json()) as InvoiceBody;

      const untouched = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, { dueDate: PAST_DUE_DATE });
      expect(untouched.status).toBe(200);
      expect((await detail(sc, draft.id)).lines.some((l) => l.sourceType === "DEPOSIT")).toBe(true);

      const cleared = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, { depositRefs: [] });
      expect(cleared.status).toBe(200);
      expect((await detail(sc, draft.id)).lines.some((l) => l.sourceType === "DEPOSIT")).toBe(false);
    });

    it("kind inconnu, id non UUID, entrée non objet : 400", async () => {
      const sc = await scenario("FlowRefsShape");
      const base = { projectId: sc.projectId, clientOrgId: sc.clientOrgId };

      const badKind = await post(sc.ownerCookie, "/api/invoices", { ...base, depositRefs: [{ kind: "OTHER", id: UNKNOWN_UUID }] });
      const badId = await post(sc.ownerCookie, "/api/invoices", { ...base, depositRefs: [{ kind: "INVOICE", id: "x" }] });
      const notArray = await post(sc.ownerCookie, "/api/invoices", { ...base, depositRefs: "INVOICE" });

      expect([badKind.status, badId.status, notArray.status]).toEqual([400, 400, 400]);
    });

    it("acompte consommé par un autre brouillon : 409 DEPOSIT_UNAVAILABLE", async () => {
      const sc = await scenario("FlowRefsConsumed");
      const deposit = await collectDeposit(sc);
      expect((await createBalance(sc, [deposit.id])).status).toBe(201);

      const second = await post(sc.ownerCookie, "/api/invoices", {
        projectId: sc.projectId,
        clientOrgId: sc.clientOrgId,
        depositRefs: [{ kind: "INVOICE", id: deposit.id }],
        freeLines: [{ sourceType: "FREE", description: "Conseil", quantity: "1", unitPrice: "500", vatRate: 0.2, position: 0 }],
      });

      expect(second.status).toBe(409);
      expect(((await second.json()) as { code: string }).code).toBe("DEPOSIT_UNAVAILABLE");
    });

    it("acompte d'une autre organisation : 409 DEPOSIT_UNAVAILABLE, sans oracle d'existence", async () => {
      const a = await scenario("FlowRefsOrgA");
      const deposit = await collectDeposit(a);
      const b = await scenario("FlowRefsOrgB");

      const res = await createBalance(b, [deposit.id]);

      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("DEPOSIT_UNAVAILABLE");
    });

    it("ligne libre soumise avec sourceType DEPOSIT : enregistrée en FREE", async () => {
      const sc = await scenario("FlowFreeDeposit");

      const res = await post(sc.ownerCookie, "/api/invoices", {
        clientOrgId: sc.clientOrgId,
        freeLines: [{ sourceType: "DEPOSIT", description: "Forgée", quantity: "-1", unitPrice: "100", vatRate: 0.2, position: 0 }],
      });

      if (res.status === 201) {
        const body = (await res.json()) as InvoiceBody;
        expect(body.lines.map((l) => l.sourceType)).toEqual(["FREE"]);
      } else {
        expect(res.status).toBe(400);
      }
    });
  });
});
