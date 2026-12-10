import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import { FakePaAdapter } from "@nolvi/einvoicing";
import type { BankConfirmBatchResultDto, BankImportResultDto, BankTransactionListDto } from "@nolvi/shared";
import { parisToday } from "@nolvi/shared";
import enBanking from "../i18n/en/banking.json";
import frApi from "../i18n/fr/api.json";
import frBanking from "../i18n/fr/banking.json";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-04 : validation d'un crédit vers la facture proposée ou une facture choisie, ignorer, validation groupée des
// seules correspondances sûres, refus sans effet de bord et accès concurrents. Postgres RÉEL, aucun mock du domaine.

const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_DAY = 86_400_000;
const TTC_FRENCH = "120,00";

const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};

interface TestOrg {
  orgId: string;
  cookie: string;
  clientId: string;
}

interface Credit {
  invoiceId: string;
  invoiceNumber: string;
  transactionId: string;
}

function shiftDay(day: string, deltaDays: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + deltaDays * MS_PER_DAY).toISOString().slice(0, 10);
}

function frenchDate(day: string): string {
  const [year, month, dayOfMonth] = day.split("-");
  return `${dayOfMonth}/${month}/${year}`;
}

describe("e2e BANK-04 : valider, choisir une facture, ignorer, valider en lot (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let owner: TestOrg;
  let connected: TestOrg;
  let outsider: TestOrg;
  let sequence = 0;
  const cancelCalls: string[] = [];

  const today = parisToday(new Date());

  const stripeStub = {
    paymentIntents: {
      create: async () => {
        const id = `pi_bank_confirm_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        return { id, client_secret: `${id}_secret` };
      },
      retrieve: async (id: string) => ({ id, client_secret: `${id}_secret`, status: "requires_payment_method" }),
      cancel: async (id: string) => {
        cancelCalls.push(id);
        return { id, status: "canceled" };
      },
    },
  };

  async function newOrg(label: string): Promise<TestOrg> {
    const user = await signup(app, label);
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        name: label,
        slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, user.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    return { orgId, cookie: user.cookie, clientId: await createIssuableClient(app, orgId) };
  }

  // Brouillon puis émission : renvoie l'id et le numéro légal de la facture ISSUED (120,00 TTC).
  async function issuedInvoice(org: TestOrg = owner): Promise<{ id: string; invoiceNumber: string }> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: org.cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: org.clientId }),
    });
    expect(draft.status).toBe(201);
    const id = ((await draft.json()) as { id: string }).id;
    const issue = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers: { cookie: org.cookie } });
    expect(issue.status).toBe(201);
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
    return { id, invoiceNumber: row.invoiceNumber as string };
  }

  async function importCsv(org: TestOrg, lines: string[]): Promise<BankImportResultDto> {
    const form = new FormData();
    form.append("file", new Blob([["Date;Libellé;Montant", ...lines].join("\n")], { type: "text/csv" }), "releve.csv");
    const res = await fetch(`${app.baseUrl}/api/banking/imports`, {
      method: "POST",
      headers: { cookie: org.cookie },
      body: form,
    });
    expect(res.status).toBe(200);
    return (await res.json()) as BankImportResultDto;
  }

  async function transactionIdByLabel(org: TestOrg, label: string): Promise<string> {
    const row = await app.basePrisma.bankTransaction.findFirstOrThrow({ where: { orgId: org.orgId, label } });
    return row.id;
  }

  // Facture émise + crédit importé avec un libellé unique ; `amount` et `valueDay` pilotent SAFE ou à vérifier.
  async function creditFor(
    options: { org?: TestOrg; amount?: string; valueDay?: string } = {},
  ): Promise<Credit> {
    const org = options.org ?? owner;
    const invoice = await issuedInvoice(org);
    sequence += 1;
    const label = `VIR ${invoice.invoiceNumber} PAYEUR ${sequence}`;
    await importCsv(org, [`${frenchDate(options.valueDay ?? today)};${label};${options.amount ?? TTC_FRENCH}`]);
    return { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, transactionId: await transactionIdByLabel(org, label) };
  }

  // Crédit sans facture proposée : montant qu'aucune facture ouverte ne porte.
  async function unmatchedCredit(org: TestOrg = owner): Promise<string> {
    sequence += 1;
    const label = `VIREMENT DIVERS ${sequence}`;
    await importCsv(org, [`${frenchDate(today)};${label};33,${String(10 + (sequence % 80))}`]);
    return transactionIdByLabel(org, label);
  }

  function post(path: string, body: unknown, org: TestOrg | null = owner, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(org ? { cookie: org.cookie } : {}), ...headers },
      body: JSON.stringify(body),
    });
  }

  const confirm = (id: string, body: unknown = {}, org: TestOrg | null = owner) =>
    post(`/api/banking/transactions/${id}/confirm`, body, org);
  const ignore = (id: string, org: TestOrg | null = owner) => post(`/api/banking/transactions/${id}/ignore`, {}, org);
  const confirmBatch = (ids: unknown, headers: Record<string, string> = {}) =>
    post("/api/banking/transactions/confirm-batch", { ids }, owner, headers);

  const invoiceRow = (id: string) => app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
  const creditRow = (id: string) => app.basePrisma.bankTransaction.findUniqueOrThrow({ where: { id } });
  const messageOf = async (res: Response): Promise<string> => ((await res.json()) as { message: string }).message;

  async function listTransactions(): Promise<BankTransactionListDto> {
    const res = await fetch(`${app.baseUrl}/api/banking/transactions`, { headers: { cookie: owner.cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as BankTransactionListDto;
  }

  beforeAll(async () => {
    app = await bootTestApp({
      disableThrottle: true,
      stripeClient: stripeStub,
      paPort: new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } }),
    });
    owner = await newOrg("ConfirmOrg");
    connected = await newOrg("ConfirmConnected");
    await app.basePrisma.eInvoiceConnection.create({
      data: { orgId: connected.orgId, status: "ACTIVE", activatedAt: new Date(Date.now() - 60_000) },
    });
    outsider = await newOrg("ConfirmOutsider");
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("valider un crédit à vérifier ou non rapproché (choix explicite de l'owner)", () => {
    it("un crédit à vérifier avec écart : l'owner le valide, la facture est payée en entier par virement au jour de valeur", async () => {
      const credit = await creditFor({ amount: "119,84", valueDay: today });
      expect(await creditRow(credit.transactionId)).toMatchObject({ status: "SUGGESTED", matchKind: "REVIEW" });

      const res = await confirm(credit.transactionId);

      expect(res.status).toBe(200);
      expect(await creditRow(credit.transactionId)).toMatchObject({ status: "CONFIRMED", invoiceId: credit.invoiceId });
      const invoice = await invoiceRow(credit.invoiceId);
      expect(invoice.status).toBe("PAID");
      expect(invoice.paymentMethod).toBe("TRANSFER");
      expect(invoice.paidAt?.toISOString()).toBe(`${today}T00:00:00.000Z`);
    });

    it("un crédit non rapproché + une facture choisie : cette facture est payée, le crédit est validé avec elle", async () => {
      const transactionId = await unmatchedCredit();
      const chosen = await issuedInvoice();

      const res = await confirm(transactionId, { invoiceId: chosen.id });

      expect(res.status).toBe(200);
      expect((await invoiceRow(chosen.id)).status).toBe("PAID");
      expect(await creditRow(transactionId)).toMatchObject({ status: "CONFIRMED", invoiceId: chosen.id });
    });

    it("un écart accepté sur une facture choisie est journalisé sans libellé ni payeur (WR-03)", async () => {
      const transactionId = await unmatchedCredit();
      const chosen = await issuedInvoice();
      const logs: string[] = [];
      const spy = vi.spyOn(Logger.prototype, "log").mockImplementation((message: unknown) => {
        logs.push(String(message));
      });

      const res = await confirm(transactionId, { invoiceId: chosen.id });
      spy.mockRestore();

      expect(res.status).toBe(200);
      const gapLog = logs.find((line) => line.includes("Écart accepté"));
      expect(gapLog).toContain(`transaction=${transactionId}`);
      expect(gapLog).toContain(`facture=${chosen.id}`);
      expect(gapLog).toMatch(/écart=-\d+ centimes/);
      expect(gapLog).not.toContain("PAYEUR");
    });

    it("un crédit proposé pour A et validé avec la facture B : B est payée, A reste intacte", async () => {
      const credit = await creditFor();
      const chosen = await issuedInvoice();

      const res = await confirm(credit.transactionId, { invoiceId: chosen.id });

      expect(res.status).toBe(200);
      expect((await invoiceRow(chosen.id)).status).toBe("PAID");
      expect((await invoiceRow(credit.invoiceId)).status).toBe("ISSUED");
      expect((await creditRow(credit.transactionId)).invoiceId).toBe(chosen.id);
    });

    it("un crédit non rapproché sans facture choisie : 400, rien ne change", async () => {
      const transactionId = await unmatchedCredit();

      const res = await confirm(transactionId);

      expect(res.status).toBe(400);
      expect(await messageOf(res)).toBe(frBanking.transactions.invoice_required);
      expect((await creditRow(transactionId)).status).toBe("UNMATCHED");
    });

    it("une facture choisie introuvable ou d'une autre org : 404, la facture de l'autre org est intacte", async () => {
      const transactionId = await unmatchedCredit();
      const foreign = await issuedInvoice(outsider);

      const unknown = await confirm(transactionId, { invoiceId: "00000000-0000-4000-8000-000000000001" });
      const crossOrg = await confirm(transactionId, { invoiceId: foreign.id });

      expect(unknown.status).toBe(404);
      expect(crossOrg.status).toBe(404);
      expect(await messageOf(crossOrg)).toBe(frBanking.transactions.invoice_not_found);
      expect((await invoiceRow(foreign.id)).status).toBe("ISSUED");
      expect((await creditRow(transactionId)).status).toBe("UNMATCHED");
    });

    it("une facture choisie dans une autre devise : 409, rien ne change", async () => {
      const transactionId = await unmatchedCredit();
      const chosen = await issuedInvoice();
      await app.basePrisma.invoice.update({ where: { id: chosen.id }, data: { currency: "USD" } });

      const res = await confirm(transactionId, { invoiceId: chosen.id });

      expect(res.status).toBe(409);
      expect(await messageOf(res)).toBe(frBanking.transactions.currency_mismatch);
      expect((await invoiceRow(chosen.id)).status).toBe("ISSUED");
      expect((await creditRow(transactionId)).status).toBe("UNMATCHED");
    });

    it("un avoir choisi : 400, le crédit garde son statut", async () => {
      const transactionId = await unmatchedCredit();
      const original = await issuedInvoice();
      const creditNote = await post(`/api/invoices/${original.id}/credit-note`, {});
      expect(creditNote.status).toBe(201);
      const creditNoteId = ((await creditNote.json()) as { id: string }).id;

      const res = await confirm(transactionId, { invoiceId: creditNoteId });

      expect(res.status).toBe(400);
      expect(await messageOf(res)).toBe(frApi.pay_link.credit_note_not_payable);
      expect((await creditRow(transactionId)).status).toBe("UNMATCHED");
    });

    it("une facture choisie déjà payée : 409", async () => {
      const transactionId = await unmatchedCredit();
      const chosen = await issuedInvoice();
      await post(`/api/invoices/${chosen.id}/mark-paid`, { method: "CHECK" });

      const res = await confirm(transactionId, { invoiceId: chosen.id });

      expect(res.status).toBe(409);
      expect(await messageOf(res)).toBe(frApi.invoices.already_paid);
      expect((await creditRow(transactionId)).status).toBe("UNMATCHED");
    });

    it("un jour de valeur avant l'émission de la facture : refusé même à la main, rien n'est payé", async () => {
      const credit = await creditFor({ valueDay: shiftDay(today, -2) });
      expect(await creditRow(credit.transactionId)).toMatchObject({ status: "SUGGESTED", matchKind: "REVIEW" });

      const res = await confirm(credit.transactionId);

      expect(res.status).toBe(400);
      expect(await messageOf(res)).toBe(frApi.pay_link.paid_date_before_issue);
      expect((await invoiceRow(credit.invoiceId)).status).toBe("ISSUED");
      expect((await creditRow(credit.transactionId)).status).toBe("SUGGESTED");
    });

    it("un jour de valeur futur est ramené à aujourd'hui (Paris)", async () => {
      const credit = await creditFor({ valueDay: shiftDay(today, 1) });

      expect((await confirm(credit.transactionId)).status).toBe(200);

      expect((await invoiceRow(credit.invoiceId)).paidAt?.toISOString()).toBe(`${today}T00:00:00.000Z`);
    });

    it("un crédit déjà validé ou ignoré : 409 not_confirmable", async () => {
      const credit = await creditFor();
      expect((await confirm(credit.transactionId)).status).toBe(200);
      const ignoredId = await unmatchedCredit();
      expect((await ignore(ignoredId)).status).toBe(200);

      const confirmed = await confirm(credit.transactionId);
      const ignored = await confirm(ignoredId, { invoiceId: credit.invoiceId });

      expect(confirmed.status).toBe(409);
      expect(await messageOf(confirmed)).toBe(frBanking.transactions.not_confirmable);
      expect(ignored.status).toBe(409);
    });
  });

  describe("même transition qu'un marquage manuel (212, paiements carte)", () => {
    it("une facture transmise : la notice d'encaissement existe après la validation bancaire", async () => {
      const credit = await creditFor({ org: connected });
      const transmission = await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId: credit.invoiceId } });
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmission.id },
        data: { status: "DEPOSITED", paInvoiceId: `pa-${credit.invoiceId}` },
      });

      const res = await confirm(credit.transactionId, {}, connected);

      expect(res.status).toBe(200);
      const notices = await app.basePrisma.invoiceCollectionNotice.findMany({ where: { invoiceId: credit.invoiceId } });
      expect(notices).toHaveLength(1);
    });

    it("un paiement carte en attente est annulé après la validation bancaire", async () => {
      const credit = await creditFor();
      const link = await fetch(`${app.baseUrl}/api/invoices/${credit.invoiceId}/pay-link`, {
        method: "POST",
        headers: { cookie: owner.cookie },
      });
      expect(link.status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId: credit.invoiceId } });

      expect((await confirm(credit.transactionId)).status).toBe(200);

      expect(cancelCalls).toContain(payment.stripePaymentIntentId);
      expect((await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("FAILED");
    });
  });

  describe("ignorer", () => {
    it("un crédit non rapproché devient IGNORED avec sa date de décision, un ré-import ne le ramène pas", async () => {
      sequence += 1;
      const line = `${frenchDate(today)};VIREMENT A IGNORER ${sequence};44,${String(10 + (sequence % 80))}`;
      await importCsv(owner, [line]);
      const id = await transactionIdByLabel(owner, `VIREMENT A IGNORER ${sequence}`);

      const res = await ignore(id);

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id, status: "IGNORED" });
      expect((await creditRow(id)).decidedAt).not.toBeNull();
      const again = await importCsv(owner, [line]);
      expect(again.created).toBe(0);
      expect((await creditRow(id)).status).toBe("IGNORED");
    });

    it("un crédit proposé devient IGNORED et perd sa facture", async () => {
      const credit = await creditFor({ amount: "119,84" });

      expect((await ignore(credit.transactionId)).status).toBe(200);

      expect(await creditRow(credit.transactionId)).toMatchObject({
        status: "IGNORED",
        invoiceId: null,
        matchKind: null,
        gapCents: null,
      });
      expect((await invoiceRow(credit.invoiceId)).status).toBe("ISSUED");
    });

    it("un crédit validé ne s'ignore pas : 409 not_ignorable", async () => {
      const credit = await creditFor();
      expect((await confirm(credit.transactionId)).status).toBe(200);

      const res = await ignore(credit.transactionId);

      expect(res.status).toBe(409);
      expect(await messageOf(res)).toBe(frBanking.transactions.not_ignorable);
      expect((await creditRow(credit.transactionId)).status).toBe("CONFIRMED");
    });

    it("un identifiant inconnu ou qui n'est pas un UUID : 404", async () => {
      expect((await ignore("pas-un-uuid")).status).toBe(404);
      expect((await ignore("00000000-0000-4000-8000-000000000002")).status).toBe(404);
    });
  });

  describe("validation en un clic des correspondances sûres", () => {
    it("trois crédits sûrs : trois factures payées par virement", async () => {
      const credits = [await creditFor(), await creditFor(), await creditFor()];
      expect(await creditRow(credits[0].transactionId)).toMatchObject({ status: "SUGGESTED", matchKind: "SAFE" });

      const res = await confirmBatch(credits.map((credit) => credit.transactionId));

      expect(res.status).toBe(200);
      const body = (await res.json()) as BankConfirmBatchResultDto;
      expect(body).toMatchObject({ confirmed: 3, failed: 0 });
      for (const credit of credits) {
        const invoice = await invoiceRow(credit.invoiceId);
        expect(invoice.status).toBe("PAID");
        expect(invoice.paymentMethod).toBe("TRANSFER");
      }
    });

    it("un crédit sûr, un à vérifier, un non rapproché : un seul validé, les deux autres refusés not_safe, traduits", async () => {
      const safe = await creditFor();
      const review = await creditFor({ amount: "119,84" });
      const unmatched = await unmatchedCredit();
      const ids = [safe.transactionId, review.transactionId, unmatched];

      const french = (await (await confirmBatch(ids)).json()) as BankConfirmBatchResultDto;

      expect(french).toMatchObject({ confirmed: 1, failed: 2 });
      const refused = french.results.filter((item) => !item.ok);
      expect(refused).toHaveLength(2);
      for (const item of refused) {
        if (item.ok) continue;
        expect(item.errorKey).toBe("banking.transactions.not_safe");
        expect(item.message).toBe(frBanking.transactions.not_safe);
      }
      expect((await invoiceRow(review.invoiceId)).status).toBe("ISSUED");
      expect((await creditRow(review.transactionId)).status).toBe("SUGGESTED");

      const another = await creditFor({ amount: "119,84" });
      const english = (await (
        await confirmBatch([another.transactionId], { "accept-language": "en" })
      ).json()) as BankConfirmBatchResultDto;
      const first = english.results[0];
      expect(first.ok).toBe(false);
      if (!first.ok) expect(first.message).toBe(enBanking.transactions.not_safe);
    });

    it("une facture payée à la main juste avant : celle-là est refusée, les autres validées", async () => {
      const first = await creditFor();
      const second = await creditFor();
      const third = await creditFor();
      await post(`/api/invoices/${second.invoiceId}/mark-paid`, { method: "CHECK" });

      const res = await confirmBatch([first, second, third].map((credit) => credit.transactionId));

      const body = (await res.json()) as BankConfirmBatchResultDto;
      expect(body).toMatchObject({ confirmed: 2, failed: 1 });
      const refused = body.results.find((item) => item.id === second.transactionId);
      expect(refused?.ok).toBe(false);
      if (refused && !refused.ok) expect(refused.message).toBe(frApi.invoices.already_paid);
      expect((await creditRow(second.transactionId)).status).toBe("SUGGESTED");
      expect((await creditRow(first.transactionId)).status).toBe("CONFIRMED");
      expect((await creditRow(third.transactionId)).status).toBe("CONFIRMED");
    });

    it("une proposition dont la facture a été payée par Stripe n'est ni confirmable ni validée en lot", async () => {
      const credit = await creditFor();
      const link = await fetch(`${app.baseUrl}/api/invoices/${credit.invoiceId}/pay-link`, {
        method: "POST",
        headers: { cookie: owner.cookie },
      });
      expect(link.status).toBe(201);
      await app.basePrisma.payment.updateMany({ where: { invoiceId: credit.invoiceId }, data: { status: "PAID" } });
      await app.basePrisma.invoice.update({
        where: { id: credit.invoiceId },
        data: { status: "PAID", paidAt: new Date(), paymentMethod: null },
      });

      const listed = await listTransactions();
      const item = listed.items.find((candidate) => candidate.id === credit.transactionId);
      expect(item).toMatchObject({ confirmable: false, invoiceSettled: true });
      const body = (await (await confirmBatch([credit.transactionId])).json()) as BankConfirmBatchResultDto;

      expect(body).toMatchObject({ confirmed: 0, failed: 1 });
      expect((await creditRow(credit.transactionId)).status).toBe("SUGGESTED");
    });

    it("51 ids, des doublons, un id qui n'est pas un UUID ou aucun id : 400", async () => {
      const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      const fiftyOne = Array.from({ length: 51 }, (_, index) => uuid(index + 1));

      expect((await confirmBatch(fiftyOne)).status).toBe(400);
      expect((await confirmBatch([uuid(1), uuid(1)])).status).toBe(400);
      expect((await confirmBatch(["pas-un-uuid"])).status).toBe(400);
      expect((await confirmBatch([])).status).toBe(400);
    });

    it("un id d'une autre org dans le lot : refusé not_found, rien ne change chez l'autre org", async () => {
      const mine = await creditFor();
      const foreign = await creditFor({ org: outsider });

      const body = (await (await confirmBatch([mine.transactionId, foreign.transactionId])).json()) as BankConfirmBatchResultDto;

      expect(body).toMatchObject({ confirmed: 1, failed: 1 });
      const refused = body.results.find((item) => item.id === foreign.transactionId);
      expect(refused?.ok).toBe(false);
      if (refused && !refused.ok) expect(refused.message).toBe(frBanking.transactions.not_found);
      expect((await invoiceRow(foreign.invoiceId)).status).toBe("ISSUED");
      expect((await creditRow(foreign.transactionId)).status).toBe("SUGGESTED");
    });
  });

  describe("accès concurrents", () => {
    it("deux validations simultanées du même crédit : une seule réussit, la facture est payée une fois", async () => {
      const credit = await creditFor();

      const results = await Promise.all([confirm(credit.transactionId), confirm(credit.transactionId)]);

      const statuses = results.map((res) => res.status).sort();
      expect(statuses[0]).toBe(200);
      expect([400, 409]).toContain(statuses[1]);
      expect((await invoiceRow(credit.invoiceId)).status).toBe("PAID");
      expect(await creditRow(credit.transactionId)).toMatchObject({ status: "CONFIRMED", invoiceId: credit.invoiceId });
    });

    it("un crédit validé en même temps vers deux factures différentes : une seule payée, l'autre reste émise, 409 pour le perdant (T-05-38)", async () => {
      const transactionId = await unmatchedCredit();
      const first = await issuedInvoice();
      const second = await issuedInvoice();

      const results = await Promise.all([
        confirm(transactionId, { invoiceId: first.id }),
        confirm(transactionId, { invoiceId: second.id }),
      ]);

      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
      const statuses = [(await invoiceRow(first.id)).status, (await invoiceRow(second.id)).status].sort();
      expect(statuses).toEqual(["ISSUED", "PAID"]);
      const row = await creditRow(transactionId);
      expect(row.status).toBe("CONFIRMED");
      const winner = results[0].status === 200 ? first : second;
      expect(row.invoiceId).toBe(winner.id);
    });

    it("deux crédits qui proposent la même facture, validés ensemble : une seule réussit", async () => {
      const invoice = await issuedInvoice();
      sequence += 1;
      const labels = [`VIR ${invoice.invoiceNumber} COURSE ${sequence} A`, `VIR ${invoice.invoiceNumber} COURSE ${sequence} B`];
      await importCsv(owner, labels.map((label) => `${frenchDate(today)};${label};${TTC_FRENCH}`));
      const ids = [await transactionIdByLabel(owner, labels[0]), await transactionIdByLabel(owner, labels[1])];

      const results = await Promise.all(ids.map((id) => confirm(id)));

      const statuses = results.map((res) => res.status).sort();
      expect(statuses[0]).toBe(200);
      expect([400, 409]).toContain(statuses[1]);
      expect((await invoiceRow(invoice.id)).status).toBe("PAID");
      const rows = await Promise.all(ids.map((id) => creditRow(id)));
      expect(rows.filter((row) => row.status === "CONFIRMED")).toHaveLength(1);
    });
  });

  describe("proposition modifiée entre la lecture et la réservation du crédit (WR-02)", () => {
    // Simule un import qui ré-apparie le crédit juste après sa lecture par la validation : la validation garde le
    // crédit tel qu'il était lu, la base porte déjà la nouvelle proposition.
    // Import dynamique : @nolvi/db lit DATABASE_URL au chargement, fixée seulement par bootTestApp.
    async function rematchAfterRead(transactionId: string, change: Record<string, unknown>): Promise<() => void> {
      const { BankingService } = await import("@nolvi/banking");
      const banking = app._nestApp.get(BankingService);
      const original = banking.getTransaction.bind(banking);
      const spy = vi.spyOn(banking, "getTransaction").mockImplementationOnce(async (orgId, id) => {
        const read = await original(orgId, id);
        await app.basePrisma.bankTransaction.update({ where: { id: transactionId }, data: change });
        return read;
      });
      return () => spy.mockRestore();
    }

    it("un crédit re-proposé pour une autre facture après sa lecture : 409, aucune des deux factures n'est payée", async () => {
      const credit = await creditFor();
      const other = await issuedInvoice();
      const restore = await rematchAfterRead(credit.transactionId, { invoiceId: other.id });

      const res = await confirm(credit.transactionId);
      restore();

      expect(res.status).toBe(409);
      expect((await invoiceRow(credit.invoiceId)).status).toBe("ISSUED");
      expect((await invoiceRow(other.id)).status).toBe("ISSUED");
      expect((await creditRow(credit.transactionId)).status).toBe("SUGGESTED");
    });

    it("un crédit sûr rétrogradé à vérifier après sa lecture n'est pas validé en lot", async () => {
      const credit = await creditFor();
      const restore = await rematchAfterRead(credit.transactionId, { matchKind: "REVIEW", gapCents: 0 });

      const res = await confirmBatch([credit.transactionId]);
      restore();

      expect(res.status).toBe(200);
      const body = (await res.json()) as BankConfirmBatchResultDto;
      expect(body).toMatchObject({ confirmed: 0, failed: 1 });
      expect(body.results[0]).toMatchObject({ ok: false, errorKey: "banking.transactions.not_confirmable" });
      expect((await invoiceRow(credit.invoiceId)).status).toBe("ISSUED");
      expect(await creditRow(credit.transactionId)).toMatchObject({ status: "SUGGESTED", matchKind: "REVIEW" });
    });

    it("une facture choisie par l'owner reste payable même si la proposition a changé après la lecture", async () => {
      const transactionId = await unmatchedCredit();
      const chosen = await issuedInvoice();
      const restore = await rematchAfterRead(transactionId, { status: "SUGGESTED", matchKind: "REVIEW", invoiceId: chosen.id, gapCents: 5 });

      const res = await confirm(transactionId, { invoiceId: chosen.id });
      restore();

      expect(res.status).toBe(200);
      expect((await invoiceRow(chosen.id)).status).toBe("PAID");
    });
  });
});
