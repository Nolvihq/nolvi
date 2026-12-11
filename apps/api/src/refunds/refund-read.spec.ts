import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import frApi from "../i18n/fr/api.json";
import { bootTestApp } from "../test-app";
import { bootRefundOrg, issuePaidInvoice, StripeStub, TTC_CENTS, type OrgCtx } from "../test-helpers/refund-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// e2e RFD-02 (v1.4 phase 2, 02-08) : GET /api/invoices/:creditNoteId/refund sur Postgres RÉEL. Le remboursement est créé
// par le vrai flux d'avoir ; la doublure Stripe répond « encaissé, carte, aucun litige » au pré-vol (02-07) et crée un
// remboursement réussi. Le filtre global remplace l'i18nKey par le message traduit (français par défaut), lu au catalogue.

const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000000";

interface RefundBody {
  refund: {
    id: string;
    status: string;
    blockReason: string | null;
    failureCode: string | null;
    amountCents: number;
    channel: string | null;
    failedAt: string | null;
    succeededAt: string | null;
    manual: { date: string; method: string; note: string | null } | null;
    canRetry: boolean;
    canMarkManual: boolean;
    events: { kind: string; code: string | null; occurredAt: string }[];
  } | null;
}

describe("e2e RFD-02 : lecture du remboursement d'un avoir (real Postgres)", () => {
  const stripe = new StripeStub();
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let owner: OrgCtx;
  let other: OrgCtx;
  let memberCookie: string;

  const post = (cookie: string, path: string, body?: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const get = (cookie: string, creditNoteId: string) =>
    fetch(`${app.baseUrl}/api/invoices/${creditNoteId}/refund`, { headers: { cookie } });

  async function issueUnpaidInvoice(): Promise<string> {
    const draft = await post(owner.cookie, "/api/invoices", { ...DRAFT_BODY, clientOrgId: owner.clientId });
    expect(draft.status).toBe(201);
    const { id } = (await draft.json()) as { id: string };
    expect((await post(owner.cookie, `/api/invoices/${id}/issue`)).status).toBe(201);
    return id;
  }

  async function creditNoteOf(invoiceId: string): Promise<string> {
    const res = await post(owner.cookie, `/api/invoices/${invoiceId}/credit-note`);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripe.client });
    owner = await bootRefundOrg(app, "read-owner");
    other = await bootRefundOrg(app, "read-other");
    const member = await signup(app, "read-member");
    await addMember(app, owner.cookie, owner.orgId, member.userId, "member");
    await setActive(app, member.cookie, owner.orgId);
    memberCookie = member.cookie;
  });

  afterEach(() => stripe.reset());

  afterAll(async () => {
    await app?.stop();
  });

  it("owner et membre lisent un remboursement réussi et son historique, sans identifiant Stripe", async () => {
    stripe.createEnabled = true;
    const { invoiceId } = await issuePaidInvoice(app, owner);
    const creditNoteId = await creditNoteOf(invoiceId);

    for (const cookie of [owner.cookie, memberCookie]) {
      const res = await get(cookie, creditNoteId);
      expect(res.status).toBe(200);
      const text = await res.text();
      const { refund } = JSON.parse(text) as RefundBody;
      expect(refund).toMatchObject({
        status: "SUCCEEDED",
        channel: "CARD",
        amountCents: TTC_CENTS,
        failureCode: null,
        failedAt: null,
        manual: null,
        canRetry: false,
        canMarkManual: false,
      });
      expect(refund?.succeededAt).not.toBeNull();
      // Du plus récent au plus ancien.
      expect(refund?.events.map((event) => event.kind)).toEqual(["SUCCEEDED", "SUBMITTED", "CREATED"]);
      expect(text).not.toContain("stripeRefundId");
      expect(text).not.toContain("pi_");
      expect(text).not.toContain("re_stub");
    }
  });

  it("une ligne FAILED expose failedAt, le code borné et les droits de relance et de marquage", async () => {
    stripe.createEnabled = true;
    const { invoiceId } = await issuePaidInvoice(app, owner);
    const creditNoteId = await creditNoteOf(invoiceId);
    const row = await app.basePrisma.refund.findUniqueOrThrow({ where: { creditNoteId } });
    await app.basePrisma.refund.update({ where: { id: row.id }, data: { status: "FAILED", failureCode: "BANK_DECLINED" } });
    await app.basePrisma.refundEvent.create({
      data: { orgId: owner.orgId, refundId: row.id, kind: "FAILED", code: "BANK_DECLINED", occurredAt: new Date("2030-02-03T10:00:00.000Z") },
    });

    const { refund } = (await (await get(owner.cookie, creditNoteId)).json()) as RefundBody;

    expect(refund).toMatchObject({ status: "FAILED", failureCode: "BANK_DECLINED", canRetry: true, canMarkManual: true });
    expect(refund?.failedAt).toBe("2030-02-03T10:00:00.000Z");
  });

  it("ALREADY_REFUNDED n'est pas relançable, un code hors liste devient UNKNOWN", async () => {
    stripe.createEnabled = true;
    const { invoiceId } = await issuePaidInvoice(app, owner);
    const creditNoteId = await creditNoteOf(invoiceId);
    const row = await app.basePrisma.refund.findUniqueOrThrow({ where: { creditNoteId } });

    await app.basePrisma.refund.update({ where: { id: row.id }, data: { status: "FAILED", failureCode: "ALREADY_REFUNDED" } });
    const already = (await (await get(owner.cookie, creditNoteId)).json()) as RefundBody;
    await app.basePrisma.refund.update({ where: { id: row.id }, data: { failureCode: "code_inconnu_de_stripe" } });
    const unknown = (await (await get(owner.cookie, creditNoteId)).json()) as RefundBody;

    expect(already.refund).toMatchObject({ failureCode: "ALREADY_REFUNDED", canRetry: false, canMarkManual: true });
    expect(unknown.refund).toMatchObject({ failureCode: "UNKNOWN", canRetry: true });
  });

  it("un identifiant qui n'est pas un UUID répond 404 avec le message du catalogue", async () => {
    const res = await get(owner.cookie, "pas-un-uuid");

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ message: frApi.refunds.not_found });
  });

  it("l'avoir d'une autre organisation répond 404", async () => {
    stripe.createEnabled = true;
    const { invoiceId } = await issuePaidInvoice(app, owner);
    const creditNoteId = await creditNoteOf(invoiceId);

    expect((await get(other.cookie, creditNoteId)).status).toBe(404);
  });

  it("l'identifiant de la facture d'origine (pas un avoir) répond 404, comme un UUID inconnu", async () => {
    const { invoiceId } = await issuePaidInvoice(app, owner);

    expect((await get(owner.cookie, invoiceId)).status).toBe(404);
    expect((await get(owner.cookie, UNKNOWN_UUID)).status).toBe(404);
  });

  it("un avoir sans remboursement (facture jamais payée) répond { refund: null }", async () => {
    const creditNoteId = await creditNoteOf(await issueUnpaidInvoice());

    const res = await get(owner.cookie, creditNoteId);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ refund: null });
  });

  it("un avoir sur une facture payée à la main donne MANUAL_REQUIRED avec failureCode null, jamais UNKNOWN", async () => {
    const invoiceId = await issueUnpaidInvoice();
    expect((await post(owner.cookie, `/api/invoices/${invoiceId}/mark-paid`, { method: "TRANSFER" })).status).toBe(200);
    const creditNoteId = await creditNoteOf(invoiceId);

    const { refund } = (await (await get(owner.cookie, creditNoteId)).json()) as RefundBody;

    expect(refund).toMatchObject({ status: "MANUAL_REQUIRED", failureCode: null, canMarkManual: true, canRetry: false });
  });

  it("sans session : refusé", async () => {
    const res = await fetch(`${app.baseUrl}/api/invoices/${UNKNOWN_UUID}/refund`);

    expect([401, 403]).toContain(res.status);
  });
});
