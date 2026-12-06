import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parisToday } from "@nolvi/shared";
import frApi from "../i18n/fr/api.json";
import { bootTestApp } from "../test-app";
import { bootRefundOrg, seedRefundRow, StripeStub, type OrgCtx, type RowPatch, type Seeded } from "../test-helpers/refund-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";
import type { RefundActionsService as RefundActionsServiceType } from "./refund-actions.service";
import type { RefundDispatchService as RefundDispatchServiceType } from "./refund-dispatch.service";
import type { RefundRowsWriter as RefundRowsWriterType } from "./refund-rows.writer";

// e2e RFD-04 (v1.4 phase 2, 02-08) : l'owner marque un remboursement comme fait à la main (D-19) ou relance un échec (D-18),
// sur Postgres RÉEL.
// Les routes sont adressées par l'identifiant de l'avoir. La doublure Stripe est programmable (list, cancel, create) :
// chaque cas vérifie en base ET sur les appels Stripe qu'aucun argent ne part et qu'aucun remboursement vivant n'est oublié.

const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000000";
const DAY_MS = 86_400_000;

describe("e2e RFD-04 : actions de l'owner sur le remboursement d'un avoir (real Postgres)", () => {
  const stripe = new StripeStub();
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let owner: OrgCtx;
  let other: OrgCtx;
  let memberCookie: string;
  let ownerUserId: string;
  let RefundActionsService: new (...args: never[]) => RefundActionsServiceType;
  let RefundDispatchService: new (...args: never[]) => RefundDispatchServiceType;
  let RefundRowsWriter: new (...args: never[]) => RefundRowsWriterType;

  const today = () => parisToday(new Date());
  const validBody = () => ({ date: today(), method: "TRANSFER", note: "Virement du 3 décembre" });
  const post = (cookie: string, path: string, body?: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const markManual = (cookie: string, creditNoteId: string, body: unknown = validBody()) =>
    post(cookie, `/api/invoices/${creditNoteId}/refund/mark-manual`, body);
  const retry = (cookie: string, creditNoteId: string) => post(cookie, `/api/invoices/${creditNoteId}/refund/retry`);
  const reload = (refundId: string) => app.basePrisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  const eventKinds = async (refundId: string) =>
    (await app.basePrisma.refundEvent.findMany({ where: { refundId }, orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }] })).map((e) => e.kind);

  // Ligne posée dans un état donné (sans envoi) ; `extra` règle les colonnes que le gabarit ne couvre pas.
  async function seed(patch: RowPatch, extra: Record<string, unknown> = {}): Promise<Seeded> {
    const seeded = await seedRefundRow(app, owner, patch);
    if (Object.keys(extra).length > 0) await app.basePrisma.refund.update({ where: { id: seeded.refundId }, data: extra });
    return seeded;
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripe.client });
    ({ RefundActionsService } = await import("./refund-actions.service"));
    ({ RefundDispatchService } = await import("./refund-dispatch.service"));
    ({ RefundRowsWriter } = await import("./refund-rows.writer"));
    owner = await bootRefundOrg(app, "manual-owner");
    other = await bootRefundOrg(app, "manual-other");
    const member = await signup(app, "manual-member");
    await addMember(app, owner.cookie, owner.orgId, member.userId, "member");
    await setActive(app, member.cookie, owner.orgId);
    memberCookie = member.cookie;
    const session = await app.auth.api.getSession({ headers: new Headers({ cookie: owner.cookie }) });
    ownerUserId = session!.user.id;
  });

  afterEach(() => {
    stripe.reset();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("cas nominal", () => {
    it("MANUAL_REQUIRED : 204, MANUAL_DONE avec date, moyen, note et auteur, événement MANUAL_MARKED, aucun appel Stripe", async () => {
      const { creditNoteId, refundId } = await seed({ status: "MANUAL_REQUIRED", stripeRefundId: null, submitStartedAt: null });

      const res = await markManual(owner.cookie, creditNoteId, { date: today(), method: "TRANSFER", note: "Virement reçu" });

      expect(res.status).toBe(204);
      const row = await reload(refundId);
      expect(row).toMatchObject({
        status: "MANUAL_DONE",
        manualMethod: "TRANSFER",
        manualNote: "Virement reçu",
        manualByUserId: ownerUserId,
        nextAttemptAt: null,
        lockedUntil: null,
      });
      expect(row.manualDate?.toISOString()).toBe(`${today()}T00:00:00.000Z`);
      const event = await app.basePrisma.refundEvent.findFirstOrThrow({ where: { refundId, kind: "MANUAL_MARKED" } });
      expect(event.actorUserId).toBe(ownerUserId);
      expect(stripe.createCalls).toHaveLength(0);
      expect(stripe.refundCancelCalls).toHaveLength(0);
      expect(stripe.cancelCalls).toHaveLength(0);
    });

    it("BLOCKED DISPUTE_LOST : 204, MANUAL_DONE (seule sortie de ce blocage)", async () => {
      const { creditNoteId, refundId } = await seed(
        { status: "BLOCKED", stripeRefundId: null, submitStartedAt: null },
        { blockReason: "DISPUTE_LOST", nextAttemptAt: null },
      );

      const res = await markManual(owner.cookie, creditNoteId);

      expect(res.status).toBe(204);
      expect(await reload(refundId)).toMatchObject({ status: "MANUAL_DONE", manualNote: "Virement du 3 décembre" });
    });

    it("la note est facultative : absente, manualNote reste nul", async () => {
      const { creditNoteId, refundId } = await seed({ status: "MANUAL_REQUIRED", stripeRefundId: null, submitStartedAt: null });

      const res = await markManual(owner.cookie, creditNoteId, { date: parisToday(new Date()), method: "CHECK" });

      expect(res.status).toBe(204);
      expect(await reload(refundId)).toMatchObject({ status: "MANUAL_DONE", manualMethod: "CHECK", manualNote: null });
    });
  });

  describe("statuts refusés", () => {
    it.each(["QUEUED", "SUBMITTING", "PENDING", "SUCCEEDED", "NOT_REQUIRED", "MANUAL_DONE"])(
      "%s : 409 mark_not_allowed, la ligne ne change pas",
      async (status) => {
        const { creditNoteId, refundId } = await seed({ status, stripeRefundId: null, submitStartedAt: null });
        const before = await reload(refundId);

        const res = await markManual(owner.cookie, creditNoteId);

        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ message: frApi.refunds.mark_not_allowed });
        const after = await reload(refundId);
        expect(after.status).toBe(status);
        expect(after.updatedAt).toEqual(before.updatedAt);
        expect(await eventKinds(refundId)).not.toContain("MANUAL_MARKED");
      },
    );
  });

  describe("rôle et isolation", () => {
    it("un membre reçoit 403 et la ligne ne change pas", async () => {
      const { creditNoteId, refundId } = await seed({ status: "MANUAL_REQUIRED", stripeRefundId: null, submitStartedAt: null });

      expect((await markManual(memberCookie, creditNoteId)).status).toBe(403);

      expect((await reload(refundId)).status).toBe("MANUAL_REQUIRED");
    });

    it("l'avoir d'une autre organisation répond 404 not_found et la ligne ne change pas", async () => {
      const { creditNoteId, refundId } = await seed({ status: "MANUAL_REQUIRED", stripeRefundId: null, submitStartedAt: null });

      const res = await markManual(other.cookie, creditNoteId);

      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.not_found });
      expect((await reload(refundId)).status).toBe("MANUAL_REQUIRED");
    });

    it("l'identifiant de la facture d'origine répond 404 not_found", async () => {
      const { creditNoteId } = await seed({ status: "MANUAL_REQUIRED", stripeRefundId: null, submitStartedAt: null });
      const { invoiceId } = await app.basePrisma.refund.findUniqueOrThrow({ where: { creditNoteId } });

      const res = await markManual(owner.cookie, invoiceId);

      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.not_found });
    });

    it("un avoir sans ligne de remboursement, un UUID inconnu ou un id invalide répondent 404 not_found", async () => {
      const draft = await post(owner.cookie, "/api/invoices", { ...DRAFT_BODY, clientOrgId: owner.clientId });
      const { id } = (await draft.json()) as { id: string };
      await post(owner.cookie, `/api/invoices/${id}/issue`);
      const noRowCreditNote = ((await (await post(owner.cookie, `/api/invoices/${id}/credit-note`)).json()) as { id: string }).id;

      for (const target of [noRowCreditNote, UNKNOWN_UUID, "pas-un-uuid"]) {
        const res = await markManual(owner.cookie, target);
        expect(res.status).toBe(404);
        expect(await res.json()).toMatchObject({ message: frApi.refunds.not_found });
      }
    });
  });

  describe("corps de la requête (D-19)", () => {
    const bodies: [string, () => unknown][] = [
      ["date de demain (Paris)", () => ({ date: parisToday(new Date(Date.now() + 2 * DAY_MS)), method: "TRANSFER" })],
      ["date antérieure à l'émission de l'avoir", () => ({ date: "2020-01-01", method: "TRANSFER" })],
    ];
    it.each(bodies)("%s : 400 date_out_of_range, la ligne ne change pas", async (_label, body) => {
      const { creditNoteId, refundId } = await seed({ status: "MANUAL_REQUIRED", stripeRefundId: null, submitStartedAt: null });

      const res = await markManual(owner.cookie, creditNoteId, body());

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.date_out_of_range });
      expect((await reload(refundId)).status).toBe("MANUAL_REQUIRED");
    });

    // WR-01 : IsISO8601 strict accepte aussi les formes ordinale, semaine et basique, qui ne sont pas un jour AAAA-MM-JJ.
    // L'avoir est daté du 1er janvier de l'an dernier : sans cela, ces chaînes sortent déjà des bornes et le défaut ne se voit pas.
    const parisYear = () => Number(parisToday(new Date()).slice(0, 4));
    const NON_CALENDAR_FORMS: [string, (year: number) => string][] = [
      ["ordinale", (year) => `${year}-050`],
      ["semaine", (year) => `${year}-W10-3`],
      ["basique", (year) => `${year}0315`],
    ];
    it.each(NON_CALENDAR_FORMS)(
      "WR-01 : date %s : 400 date_out_of_range avant tout appel Stripe, la ligne ne change pas",
      async (_label, build) => {
        const year = parisYear() - 1;
        const stripeId = `re_wr01_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const { creditNoteId, refundId } = await seed({ status: "FAILED", stripeRefundId: stripeId }, { failureCode: "REQUIRES_ACTION" });
        await app.basePrisma.$executeRaw`UPDATE "Invoice" SET "issuedAt" = ${`${year}-01-01T12:00:00`}::timestamp WHERE "id" = ${creditNoteId}`;
        stripe.willReturn({ id: stripeId, status: "requires_action" });

        const res = await markManual(owner.cookie, creditNoteId, { date: build(year), method: "TRANSFER" });

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ message: frApi.refunds.date_out_of_range });
        expect(stripe.retrieveCalls).toHaveLength(0);
        expect(stripe.refundCancelCalls).toHaveLength(0);
        expect(await reload(refundId)).toMatchObject({ status: "FAILED", failureCode: "REQUIRES_ACTION", manualDate: null });
      },
    );

    it.each<[string, unknown]>([
      ["note de 501 caractères", { date: parisToday(new Date()), method: "TRANSFER", note: "x".repeat(501) }],
      ["moyen CASH inconnu", { date: parisToday(new Date()), method: "CASH" }],
      ["date absente", { method: "TRANSFER" }],
      ["date illisible", { date: "demain", method: "TRANSFER" }],
    ])("%s : 400, la ligne ne change pas", async (_label, body) => {
      const { creditNoteId, refundId } = await seed({ status: "MANUAL_REQUIRED", stripeRefundId: null, submitStartedAt: null });

      expect((await markManual(owner.cookie, creditNoteId, body)).status).toBe(400);

      expect((await reload(refundId)).status).toBe("MANUAL_REQUIRED");
    });

    it("statut et montant envoyés par le client sont ignorés (whitelist)", async () => {
      const { creditNoteId, refundId } = await seed({ status: "MANUAL_REQUIRED", stripeRefundId: null, submitStartedAt: null });
      const before = await reload(refundId);

      const res = await markManual(owner.cookie, creditNoteId, { ...validBody(), status: "SUCCEEDED", amountCents: 1 });

      expect(res.status).toBe(204);
      expect(await reload(refundId)).toMatchObject({ status: "MANUAL_DONE", amountCents: before.amountCents });
    });
  });

  describe("ambiguïté et course avec Stripe (T-02-31)", () => {
    const liveRefund = (paymentIntentId: string, refundId: string, status = "succeeded") => ({
      id: "re_found_at_stripe",
      status,
      amount: 12000,
      payment_intent: paymentIntentId,
      metadata: { refundId },
    });

    it("FAILED avec envoi commencé et sans id Stripe : un remboursement vivant retrouvé est adopté, 409 state_changed", async () => {
      const { creditNoteId, refundId, paymentIntentId } = await seed({ status: "FAILED", stripeRefundId: null }, { failureCode: "RETRIES_EXHAUSTED" });
      stripe.listed.set(paymentIntentId, [liveRefund(paymentIntentId, refundId)]);

      const res = await markManual(owner.cookie, creditNoteId);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.state_changed });
      expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", stripeRefundId: "re_found_at_stripe" });
    });

    it("un remboursement Stripe échoué d'un essai antérieur n'est jamais adopté : 204 MANUAL_DONE", async () => {
      const { creditNoteId, refundId, paymentIntentId } = await seed({ status: "FAILED", stripeRefundId: null }, { failureCode: "RETRIES_EXHAUSTED" });
      stripe.listed.set(paymentIntentId, [liveRefund(paymentIntentId, refundId, "failed")]);

      const res = await markManual(owner.cookie, creditNoteId);

      expect(res.status).toBe(204);
      expect(await reload(refundId)).toMatchObject({ status: "MANUAL_DONE", stripeRefundId: null });
    });

    it("la liste Stripe en erreur : 409 stripe_unverifiable, la ligne ne change pas", async () => {
      const { creditNoteId, refundId, paymentIntentId } = await seed({ status: "FAILED", stripeRefundId: null }, { failureCode: "RETRIES_EXHAUSTED" });
      stripe.listError.set(paymentIntentId, new Error("stripe injoignable"));

      const res = await markManual(owner.cookie, creditNoteId);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.stripe_unverifiable });
      expect(await reload(refundId)).toMatchObject({ status: "FAILED", manualDate: null });
      expect(await eventKinds(refundId)).not.toContain("MANUAL_MARKED");
    });

    it("FAILED REQUIRES_ACTION avec id Stripe : le remboursement est annulé une fois, puis 204 MANUAL_DONE", async () => {
      const { creditNoteId, refundId } = await seed({ status: "FAILED", stripeRefundId: "re_requires_action" }, { failureCode: "REQUIRES_ACTION" });
      stripe.willReturn({ id: "re_requires_action", status: "requires_action" });

      const res = await markManual(owner.cookie, creditNoteId);

      expect(res.status).toBe(204);
      expect(stripe.refundCancelCalls).toEqual(["re_requires_action"]);
      expect(await reload(refundId)).toMatchObject({ status: "MANUAL_DONE" });
    });

    it("l'annulation du remboursement en erreur : 409 stripe_unverifiable, la ligne ne change pas", async () => {
      const { creditNoteId, refundId } = await seed({ status: "FAILED", stripeRefundId: "re_requires_action_err" }, { failureCode: "REQUIRES_ACTION" });
      stripe.willReturn({ id: "re_requires_action_err", status: "requires_action" });
      stripe.refundCancelError = new Error("stripe injoignable");

      const res = await markManual(owner.cookie, creditNoteId);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.stripe_unverifiable });
      // L'annulation a bien été tentée : le cas exerce le chemin d'erreur de refunds.cancel, pas celui de refunds.retrieve.
      expect(stripe.refundCancelCalls).toEqual(["re_requires_action_err"]);
      expect((await reload(refundId)).status).toBe("FAILED");
    });

    it("course : la ligne a bougé pendant la vérification Stripe, 409 state_changed et rien n'est écrasé", async () => {
      const { creditNoteId, refundId, paymentIntentId } = await seed({ status: "FAILED", stripeRefundId: null }, { failureCode: "RETRIES_EXHAUSTED" });
      vi.spyOn(stripe.client.refunds, "list").mockImplementation(async () => {
        // Entre la vérification et le verrou, la ligne repart en file (relance, par exemple).
        await app.basePrisma.refund.update({ where: { id: refundId }, data: { status: "QUEUED" } });
        stripe.listed.delete(paymentIntentId);
        return { data: [] };
      });

      const res = await markManual(owner.cookie, creditNoteId);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.state_changed });
      expect(await reload(refundId)).toMatchObject({ status: "QUEUED", manualDate: null });
    });

    it("course avec le dispatch : la saisie manuelle valide entre la lecture et l'écriture SUBMITTING, refunds.create n'est jamais appelé", async () => {
      stripe.createEnabled = true;
      const { creditNoteId, refundId } = await seed(
        { status: "BLOCKED", stripeRefundId: null, submitStartedAt: null, nextAttemptAt: new Date(Date.now() - 1000) },
        { blockReason: "DISPUTE_OPEN" },
      );
      const dispatch = app._nestApp.get(RefundDispatchService) as unknown as { preflight: (...args: unknown[]) => Promise<unknown> };
      const actions = app._nestApp.get(RefundActionsService);
      const original = dispatch.preflight.bind(dispatch);
      // Le dispatch a réclamé et relu la ligne BLOCKED ; le pré-vol (« encaissé, aucun litige ») laisse partir l'envoi.
      const preflight = vi.spyOn(dispatch, "preflight").mockImplementation(async (...args: unknown[]) => {
        await actions.markManual(owner.orgId, creditNoteId, ownerUserId, validBody() as never);
        return original(...args);
      });

      await app._nestApp.get(RefundDispatchService).dispatchDue(new Date());

      // Le dispatch a bien réclamé la ligne : sans cela le test ne prouverait rien.
      expect(preflight).toHaveBeenCalledTimes(1);
      expect(stripe.createCalls).toHaveLength(0);
      expect(await reload(refundId)).toMatchObject({ status: "MANUAL_DONE", stripeRefundId: null });
      expect(await eventKinds(refundId)).not.toContain("SUBMITTED");
    });
  });

  describe("CR-01 : remboursement Stripe REQUIRES_ACTION devenu terminal (RFD-04)", () => {
    // Une route de l'owner à la fois : le comportement attendu est le même pour « marquer à la main » et « relancer ».
    type Route = "mark-manual" | "retry";
    const ROUTES: readonly Route[] = ["mark-manual", "retry"];
    const call = (route: Route, creditNoteId: string) =>
      route === "mark-manual" ? markManual(owner.cookie, creditNoteId) : retry(owner.cookie, creditNoteId);
    const seedRequiresAction = (stripeRefundId: string) =>
      seed({ status: "FAILED", stripeRefundId }, { failureCode: "REQUIRES_ACTION" });
    const uniqueId = (label: string) => `re_cr01_${label}_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    // Stripe ne sait annuler qu'un remboursement `requires_action` : tout autre état refuse l'annulation.
    const CANCEL_REFUSED = "Stripe : seul un remboursement requires_action peut être annulé";

    it.each(ROUTES.flatMap((route) => (["failed", "canceled"] as const).map((status) => [route, status] as const)))(
      "%s, remboursement Stripe %s : 204 sans annulation (Stripe refuserait)",
      async (route, status) => {
        const oldId = uniqueId(`${route}_${status}`);
        stripe.createEnabled = route === "retry";
        const { creditNoteId, refundId } = await seedRequiresAction(oldId);
        stripe.willReturn({ id: oldId, status });
        stripe.refundCancelError = new Error(CANCEL_REFUSED);

        const res = await call(route, creditNoteId);

        expect(res.status).toBe(204);
        expect(stripe.retrieveCalls).toEqual([oldId]);
        expect(stripe.refundCancelCalls).toHaveLength(0);
        const row = await reload(refundId);
        if (route === "mark-manual") {
          expect(row.status).toBe("MANUAL_DONE");
          expect(stripe.createCalls).toHaveLength(0);
        } else {
          expect(stripe.createCalls).toHaveLength(1);
          expect(stripe.createCalls[0].idempotencyKey).toBe(`refund:${refundId}:1`);
          expect(row).toMatchObject({ status: "SUCCEEDED", keyAttempt: 1 });
          expect(row.stripeRefundId).not.toBeNull();
          expect(row.stripeRefundId).not.toBe(oldId);
        }
      },
    );

    it.each(ROUTES)(
      "%s, annulation réussie chez Stripe puis verrou refusé : le second appel aboutit sans second appel d'annulation",
      async (route) => {
        const stripeId = uniqueId(`dead_end_${route}`);
        stripe.createEnabled = route === "retry";
        const { creditNoteId, refundId } = await seedRequiresAction(stripeId);
        stripe.willReturn({ id: stripeId, status: "requires_action" });
        // Seul le premier verrou est refusé : aucune autre transition ne passe avant lui, dans l'une ou l'autre route.
        const writer = app._nestApp.get(RefundRowsWriter);
        vi.spyOn(writer, "transition").mockResolvedValueOnce(false);

        const first = await call(route, creditNoteId);

        expect(first.status).toBe(409);
        expect(await first.json()).toMatchObject({ message: frApi.refunds.state_changed });
        expect(stripe.refundCancelCalls).toEqual([stripeId]);
        expect((await reload(refundId)).status).toBe("FAILED");

        // Stripe a bien annulé : il le dit désormais, et refuse toute autre annulation.
        stripe.willReturn({ id: stripeId, status: "canceled" });
        stripe.refundCancelError = new Error(CANCEL_REFUSED);

        const second = await call(route, creditNoteId);

        expect(second.status).toBe(204);
        expect(stripe.refundCancelCalls).toEqual([stripeId]);
        expect((await reload(refundId)).status).toBe(route === "mark-manual" ? "MANUAL_DONE" : "SUCCEEDED");
      },
    );

    it.each(ROUTES.flatMap((route) => (["pending", "succeeded"] as const).map((status) => [route, status] as const)))(
      "%s, remboursement Stripe %s (le client a agi) : 409 state_changed, la ligne adopte l'état Stripe, rien n'est annulé ni envoyé",
      async (route, status) => {
        const stripeId = uniqueId(`live_${route}_${status}`);
        stripe.createEnabled = true;
        const { creditNoteId, refundId, paymentIntentId } = await seedRequiresAction(stripeId);
        stripe.willReturn({ id: stripeId, status, payment_intent: paymentIntentId });

        const res = await call(route, creditNoteId);

        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ message: frApi.refunds.state_changed });
        expect(await reload(refundId)).toMatchObject({
          status: status === "pending" ? "PENDING" : "SUCCEEDED",
          stripeRefundId: stripeId,
          failureCode: null,
        });
        expect(stripe.refundCancelCalls).toHaveLength(0);
        expect(stripe.createCalls).toHaveLength(0);
        const kinds = await eventKinds(refundId);
        expect(kinds).not.toContain("MANUAL_MARKED");
        expect(kinds).not.toContain("RETRIED");
      },
    );

    it.each(ROUTES)("%s, remboursement Stripe illisible : 409 stripe_unverifiable, la ligne ne change pas", async (route) => {
      const stripeId = uniqueId(`unreadable_${route}`);
      stripe.createEnabled = true;
      const { creditNoteId, refundId } = await seedRequiresAction(stripeId);
      stripe.willThrow(stripeId, new Error("stripe injoignable"));

      const res = await call(route, creditNoteId);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.stripe_unverifiable });
      expect(stripe.refundCancelCalls).toHaveLength(0);
      expect(stripe.createCalls).toHaveLength(0);
      expect(await reload(refundId)).toMatchObject({ status: "FAILED", failureCode: "REQUIRES_ACTION", keyAttempt: 0 });
      const kinds = await eventKinds(refundId);
      expect(kinds).not.toContain("MANUAL_MARKED");
      expect(kinds).not.toContain("RETRIED");
    });
  });

  describe("relance d'un échec (D-18, C1)", () => {
    it("FAILED BANK_DECLINED : 204, QUEUED puis SUCCEEDED, clé d'idempotence incrémentée, essais remis à zéro", async () => {
      stripe.createEnabled = true;
      const { creditNoteId, refundId, paymentIntentId } = await seed({ status: "FAILED", stripeRefundId: null }, { failureCode: "BANK_DECLINED", attempts: 3 });

      const res = await retry(owner.cookie, creditNoteId);

      expect(res.status).toBe(204);
      expect(stripe.createCalls).toHaveLength(1);
      expect(stripe.createCalls[0]).toMatchObject({ payment_intent: paymentIntentId, idempotencyKey: `refund:${refundId}:1` });
      expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", keyAttempt: 1, attempts: 1, failureCode: null, lockedUntil: null });
      const events = await app.basePrisma.refundEvent.findMany({ where: { refundId }, orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }] });
      expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(["RETRIED", "SUBMITTED", "SUCCEEDED"]));
      expect(events.find((e) => e.kind === "RETRIED")?.actorUserId).toBe(ownerUserId);
    });

    it("C1 : FAILED LATE_FAILURE avec id Stripe : nouveau remboursement sous une nouvelle clé, l'ancien échoué n'est jamais adopté", async () => {
      stripe.createEnabled = true;
      const { creditNoteId, refundId, paymentIntentId } = await seed(
        { status: "FAILED", stripeRefundId: "re_old_failed_late" },
        { failureCode: "LATE_FAILURE", keyAttempt: 1, attempts: 1 },
      );
      stripe.listed.set(paymentIntentId, [{ id: "re_old_failed_late", status: "failed", amount: 12000, payment_intent: paymentIntentId, metadata: { refundId } }]);

      const res = await retry(owner.cookie, creditNoteId);

      expect(res.status).toBe(204);
      expect(stripe.createCalls).toHaveLength(1);
      expect(stripe.createCalls[0].idempotencyKey).toBe(`refund:${refundId}:2`);
      const row = await reload(refundId);
      expect(row.status).toBe("SUCCEEDED");
      expect(row.stripeRefundId).not.toBe("re_old_failed_late");
      expect(row.stripeRefundId).not.toBeNull();
    });

    it("FAILED REQUIRES_ACTION : le remboursement en attente est annulé, puis un nouvel envoi part", async () => {
      stripe.createEnabled = true;
      const { creditNoteId, refundId } = await seed({ status: "FAILED", stripeRefundId: "re_ra_retry" }, { failureCode: "REQUIRES_ACTION" });
      stripe.willReturn({ id: "re_ra_retry", status: "requires_action" });

      const res = await retry(owner.cookie, creditNoteId);

      expect(res.status).toBe(204);
      expect(stripe.refundCancelCalls).toEqual(["re_ra_retry"]);
      expect(stripe.createCalls).toHaveLength(1);
      expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", keyAttempt: 1 });
    });

    it("FAILED REQUIRES_ACTION, annulation impossible : 409 stripe_unverifiable, la ligne ne change pas", async () => {
      stripe.createEnabled = true;
      const { creditNoteId, refundId } = await seed({ status: "FAILED", stripeRefundId: "re_ra_retry_err" }, { failureCode: "REQUIRES_ACTION" });
      stripe.willReturn({ id: "re_ra_retry_err", status: "requires_action" });
      stripe.refundCancelError = new Error("stripe injoignable");

      const res = await retry(owner.cookie, creditNoteId);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.stripe_unverifiable });
      expect(stripe.createCalls).toHaveLength(0);
      expect(await reload(refundId)).toMatchObject({ status: "FAILED", keyAttempt: 0 });
    });

    it("la ligne a bougé pendant l'annulation : 409 state_changed, rien n'est écrasé ni envoyé", async () => {
      stripe.createEnabled = true;
      const { creditNoteId, refundId } = await seed({ status: "FAILED", stripeRefundId: "re_ra_retry_race" }, { failureCode: "REQUIRES_ACTION" });
      stripe.willReturn({ id: "re_ra_retry_race", status: "requires_action" });
      vi.spyOn(stripe.client.refunds, "cancel").mockImplementation(async (id: string) => {
        await app.basePrisma.refund.update({ where: { id: refundId }, data: { status: "MANUAL_DONE" } });
        return { id, status: "canceled", amount: 0, payment_intent: null };
      });

      const res = await retry(owner.cookie, creditNoteId);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.state_changed });
      expect(stripe.createCalls).toHaveLength(0);
      expect((await reload(refundId)).status).toBe("MANUAL_DONE");
    });

    it("FAILED ALREADY_REFUNDED : 409 retry_not_allowed, la ligne ne change pas", async () => {
      const { creditNoteId, refundId } = await seed({ status: "FAILED", stripeRefundId: null }, { failureCode: "ALREADY_REFUNDED" });

      const res = await retry(owner.cookie, creditNoteId);

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: frApi.refunds.retry_not_allowed });
      expect(await reload(refundId)).toMatchObject({ status: "FAILED", keyAttempt: 0 });
    });

    it.each(["SUCCEEDED", "QUEUED", "PENDING", "BLOCKED", "MANUAL_REQUIRED", "MANUAL_DONE", "NOT_REQUIRED"])(
      "%s : 409 retry_not_allowed, aucun envoi",
      async (status) => {
        stripe.createEnabled = true;
        const { creditNoteId, refundId } = await seed({ status, stripeRefundId: null, submitStartedAt: null });

        const res = await retry(owner.cookie, creditNoteId);

        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ message: frApi.refunds.retry_not_allowed });
        expect(stripe.createCalls).toHaveLength(0);
        expect((await reload(refundId)).status).toBe(status);
      },
    );

    it("un membre reçoit 403, une autre organisation et un id invalide reçoivent 404, la ligne ne change pas", async () => {
      const { creditNoteId, refundId } = await seed({ status: "FAILED", stripeRefundId: null }, { failureCode: "BANK_DECLINED" });

      expect((await retry(memberCookie, creditNoteId)).status).toBe(403);
      const cross = await retry(other.cookie, creditNoteId);
      expect(cross.status).toBe(404);
      expect(await cross.json()).toMatchObject({ message: frApi.refunds.not_found });
      expect((await retry(owner.cookie, "pas-un-uuid")).status).toBe(404);
      expect((await retry(owner.cookie, UNKNOWN_UUID)).status).toBe(404);

      expect(await reload(refundId)).toMatchObject({ status: "FAILED", keyAttempt: 0 });
    });
  });
});
