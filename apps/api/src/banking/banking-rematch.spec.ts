import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BankImportResultDto, BankTransactionListDto } from "@nolvi/shared";
import { parisToday } from "@nolvi/shared";
import frBanking from "../i18n/fr/banking.json";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-03 (nouvelle correspondance à chaque import) : chaque import refait la correspondance de TOUS les crédits
// ouverts de l'org (UNMATCHED et SUGGESTED) contre les factures ouvertes à ce moment-là. Un virement arrivé avant sa
// facture devient une proposition, une proposition dont la facture a été payée entre-temps retombe, deux virements
// pour une même facture passent à vérifier. Les crédits CONFIRMED et IGNORED ne bougent jamais. Couvre aussi la
// liste (filtre, pagination, tri). Postgres RÉEL, aucun mock.

const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_DAY = 86_400_000;
const PAGE_SIZE = 50;
const OPEN_CREDITS_SEEDED = 55;
const AMOUNT_CENTS = 12_000;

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

// YYYY-MM-DD -> DD/MM/YYYY (format français des exports de banque).
function frenchDate(day: string): string {
  const [year, month, dayOfMonth] = day.split("-");
  return `${dayOfMonth}/${month}/${year}`;
}

describe("e2e BANK-03 : chaque import refait la correspondance des crédits ouverts (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let ownerId: string;
  let orgId: string;
  let clientId: string;
  let orgCount = 0;

  const today = parisToday(new Date());
  const year = today.slice(0, 4);
  // Un débit seul : l'import n'ajoute aucun crédit mais déclenche la nouvelle correspondance.
  const debitOnly = [`${frenchDate(today)};PRELEVEMENT ABONNEMENT;-10,00`];

  // Une org neuve par scénario : la numérotation des factures repart de 0001 et les crédits ne se mélangent pas.
  async function freshOrg(): Promise<void> {
    orgCount += 1;
    const name = `Rematch${orgCount}`;
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, ownerCookie, orgId);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
  }

  async function issueInvoice(): Promise<{ id: string; invoiceNumber: string }> {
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
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
    return { id, invoiceNumber: row.invoiceNumber as string };
  }

  async function importCsv(lines: string[]): Promise<BankImportResultDto> {
    const form = new FormData();
    form.append("file", new Blob([["Date;Libellé;Montant", ...lines].join("\n")], { type: "text/csv" }), "releve.csv");
    const res = await fetch(`${app.baseUrl}/api/banking/imports`, {
      method: "POST",
      headers: { cookie: ownerCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    return (await res.json()) as BankImportResultDto;
  }

  async function listTransactions(query = ""): Promise<BankTransactionListDto> {
    const res = await fetch(`${app.baseUrl}/api/banking/transactions${query}`, { headers: { cookie: ownerCookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as BankTransactionListDto;
  }

  async function itemByLabel(label: string): Promise<BankTransactionListDto["items"][number]> {
    const item = (await listTransactions()).items.find((candidate) => candidate.label === label);
    expect(item, `crédit « ${label} » absent de la liste`).toBeDefined();
    return item as BankTransactionListDto["items"][number];
  }

  // Relevé d'un seul import portant `count` crédits UNMATCHED ou SUGGESTED, plus des crédits décidés.
  async function seedCredits(statuses: Array<"UNMATCHED" | "SUGGESTED" | "CONFIRMED" | "IGNORED">): Promise<void> {
    const statement = await app.basePrisma.bankStatementImport.create({
      data: { orgId, format: "CSV", periodTo: new Date(`${today}T00:00:00.000Z`), creditCount: statuses.length, createdById: ownerId },
    });
    await app.basePrisma.bankTransaction.createMany({
      data: statuses.map((status, index) => ({
        orgId,
        importId: statement.id,
        // 28 jours distincts : des dates de valeur égales exercent le départage par id.
        valueDate: new Date(Date.UTC(2026, 0, 1 + (index % 28))),
        amountCents: 1_000 + index,
        label: `CREDIT SEMENCE ${index}`,
        fingerprint: `seed-${orgId}-${index}`,
        status,
        ...(status === "CONFIRMED" || status === "IGNORED" ? { decidedById: ownerId, decidedAt: new Date("2026-02-01T10:00:00.000Z") } : {}),
        ...(status === "SUGGESTED" ? { matchKind: "REVIEW" as const, gapCents: 0 } : {}),
      })),
    });
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
    const owner = await signup(app, "rm-owner");
    ownerCookie = owner.cookie;
    ownerId = owner.userId;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("correspondance de tous les crédits ouverts", () => {
    it("un virement importé avant sa facture devient une proposition SAFE à l'import suivant", async () => {
      await freshOrg();
      const label = `VIR FA-${year}-0001 SARL DUPONT`;
      const first = await importCsv([`${frenchDate(today)};${label};120,00`]);
      expect(first).toMatchObject({ created: 1, safe: 0, review: 0, unmatched: 1 });
      expect(await itemByLabel(label)).toMatchObject({ status: "UNMATCHED", matchKind: null, invoice: null });

      const invoice = await issueInvoice();
      expect(invoice.invoiceNumber).toBe(`FA-${year}-0001`);
      const second = await importCsv(debitOnly);

      // Aucun crédit créé par ce second import : ses compteurs sont à zéro, la proposition vient de la relecture.
      expect(second).toMatchObject({ created: 0, safe: 0, review: 0, unmatched: 0 });
      expect(await itemByLabel(label)).toMatchObject({
        status: "SUGGESTED",
        matchKind: "SAFE",
        invoice: { id: invoice.id, invoiceNumber: invoice.invoiceNumber },
      });
    });

    it("une proposition dont la facture a été payée entre-temps retombe à UNMATCHED à l'import suivant", async () => {
      await freshOrg();
      const invoice = await issueInvoice();
      const label = `VIR ${invoice.invoiceNumber} SARL DUPONT`;
      await importCsv([`${frenchDate(today)};${label};120,00`]);
      expect(await itemByLabel(label)).toMatchObject({ status: "SUGGESTED", matchKind: "SAFE" });
      const paid = await fetch(`${app.baseUrl}/api/invoices/${invoice.id}/mark-paid`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ method: "CHECK" }),
      });
      expect(paid.status).toBe(200);

      await importCsv(debitOnly);

      expect(await itemByLabel(label)).toMatchObject({ status: "UNMATCHED", matchKind: null, invoice: null });
    });

    it("deux virements pour la même facture sur deux imports passent tous deux à vérifier (double paiement)", async () => {
      await freshOrg();
      const invoice = await issueInvoice();
      // Libellés différents : les empreintes (BANK-02) diffèrent, les deux crédits sont enregistrés.
      const acompte = `VIR ${invoice.invoiceNumber} ACOMPTE`;
      const solde = `VIR ${invoice.invoiceNumber} SOLDE`;
      const first = await importCsv([`${frenchDate(today)};${acompte};120,00`]);
      expect(first).toMatchObject({ safe: 1, review: 0 });

      const second = await importCsv([`${frenchDate(today)};${solde};120,00`]);

      // Les compteurs ne couvrent que les crédits de cet import : le premier crédit est lui aussi passé à vérifier.
      expect(second).toMatchObject({ created: 1, safe: 0, review: 1, unmatched: 0 });
      for (const label of [acompte, solde]) {
        expect(await itemByLabel(label)).toMatchObject({
          status: "SUGGESTED",
          matchKind: "REVIEW",
          gap: "0.00",
          invoice: { id: invoice.id },
        });
      }
    });

    it("un crédit CONFIRMED et un crédit IGNORED gardent statut, facture et date de décision", async () => {
      await freshOrg();
      const invoice = await issueInvoice();
      const statement = await app.basePrisma.bankStatementImport.create({
        data: { orgId, format: "CSV", periodTo: new Date(`${today}T00:00:00.000Z`), creditCount: 2, createdById: ownerId },
      });
      const decidedAt = new Date("2026-02-01T10:00:00.000Z");
      // Les deux libellés citent la facture ouverte et ont son montant : une relecture qui les toucherait les proposerait.
      const base = {
        orgId,
        importId: statement.id,
        valueDate: new Date(`${today}T00:00:00.000Z`),
        amountCents: AMOUNT_CENTS,
        decidedById: ownerId,
        decidedAt,
      };
      const confirmed = await app.basePrisma.bankTransaction.create({
        data: { ...base, label: `VIR ${invoice.invoiceNumber} CONFIRME`, fingerprint: `decided-c-${orgId}`, status: "CONFIRMED" },
      });
      const ignored = await app.basePrisma.bankTransaction.create({
        data: { ...base, label: `VIR ${invoice.invoiceNumber} IGNORE`, fingerprint: `decided-i-${orgId}`, status: "IGNORED" },
      });

      await importCsv([`${frenchDate(today)};AUTRE VIREMENT;33,00`]);

      for (const [seed, status] of [
        [confirmed, "CONFIRMED"],
        [ignored, "IGNORED"],
      ] as const) {
        const row = await app.basePrisma.bankTransaction.findUniqueOrThrow({ where: { id: seed.id } });
        expect(row.status).toBe(status);
        expect(row.invoiceId).toBeNull();
        expect(row.matchKind).toBeNull();
        expect(row.decidedAt?.toISOString()).toBe(decidedAt.toISOString());
      }
    });

    it("un relevé entièrement dans le futur enregistre une période cohérente : début jamais après la fin", async () => {
      await freshOrg();
      const future = shiftDay(today, 10);
      const later = shiftDay(today, 12);

      const body = await importCsv([`${frenchDate(future)};VIREMENT FUTUR;50,00`, `${frenchDate(later)};AUTRE FUTUR;60,00`]);

      expect(body.periodTo).toBe(today);
      const statement = await app.basePrisma.bankStatementImport.findUniqueOrThrow({ where: { id: body.importId } });
      expect(statement.periodTo.toISOString().slice(0, 10)).toBe(today);
      expect(statement.periodFrom).not.toBeNull();
      expect((statement.periodFrom as Date).getTime()).toBeLessThanOrEqual(statement.periodTo.getTime());
    });
  });

  describe("liste : filtre, pagination, tri (BANK-06)", () => {
    it("55 crédits ouverts : 50 sur la page 1, 5 sur la page 2, tri par jour de valeur décroissant puis id", async () => {
      await freshOrg();
      const open = Array.from({ length: OPEN_CREDITS_SEEDED }, (_, index) => (index < 50 ? "UNMATCHED" : "SUGGESTED") as "UNMATCHED" | "SUGGESTED");
      await seedCredits([...open, "CONFIRMED", "CONFIRMED", "CONFIRMED", "IGNORED", "IGNORED"]);

      const first = await listTransactions();
      const second = await listTransactions("?page=2");

      // Sans filtre : seuls les crédits à traiter (UNMATCHED et SUGGESTED), ni validés ni ignorés.
      expect(first.total).toBe(OPEN_CREDITS_SEEDED);
      expect(first.items).toHaveLength(PAGE_SIZE);
      expect(first.items.every((item) => item.status === "UNMATCHED" || item.status === "SUGGESTED")).toBe(true);
      expect(second.items).toHaveLength(OPEN_CREDITS_SEEDED - PAGE_SIZE);
      const ordered = [...first.items, ...second.items];
      for (let index = 1; index < ordered.length; index += 1) {
        const previous = ordered[index - 1];
        const current = ordered[index];
        const sameDay = previous?.valueDate === current?.valueDate;
        expect(
          (previous?.valueDate ?? "") > (current?.valueDate ?? "") || (sameDay && (previous?.id ?? "") < (current?.id ?? "")),
        ).toBe(true);
      }
      expect(new Set(ordered.map((item) => item.id)).size).toBe(OPEN_CREDITS_SEEDED);
    });

    it("status=CONFIRMED ne renvoie que les crédits validés", async () => {
      const confirmed = await listTransactions("?status=CONFIRMED");

      expect(confirmed.total).toBe(3);
      expect(confirmed.items).toHaveLength(3);
      expect(confirmed.items.every((item) => item.status === "CONFIRMED")).toBe(true);
    });

    it("un statut inconnu : 400 avec le message traduit de banking.transactions.invalid_query, sans clé", async () => {
      const res = await fetch(`${app.baseUrl}/api/banking/transactions?status=FOO`, { headers: { cookie: ownerCookie } });

      expect(res.status).toBe(400);
      const body = (await res.json()) as { message: string; i18nKey?: string };
      expect(body.message).toBe(frBanking.transactions.invalid_query);
      expect(body.i18nKey).toBeUndefined();
    });
  });
});
