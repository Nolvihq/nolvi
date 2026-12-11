import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BankImportResultDto, BankTransactionListDto } from "@nolvi/shared";
import { parisToday } from "@nolvi/shared";
import frBanking from "../i18n/fr/banking.json";
import { bootTestApp } from "../test-app";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-01, BANK-02, BANK-06 (tracer) : import d'un CSV à point-virgule, dédoublonnage par org, lecture
// réservée aux non-lecteurs, erreurs de lecture traduites sans écriture. Postgres RÉEL, aucun mock.
// Au plus 8 appels d'import : l'import est limité à 10 par minute et par application de test.

const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_DAY = 86_400_000;

function shiftDay(day: string, deltaDays: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + deltaDays * MS_PER_DAY).toISOString().slice(0, 10);
}

// YYYY-MM-DD -> DD/MM/YYYY (format français des exports de banque).
function frenchDate(day: string): string {
  const [year, month, dayOfMonth] = day.split("-");
  return `${dayOfMonth}/${month}/${year}`;
}

describe("e2e BANK-01/02/06 : import CSV, dédoublonnage et accès (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let memberCookie: string;
  let viewerCookie: string;
  let outsiderCookie: string;
  let orgId: string;

  const today = parisToday(new Date());
  const yesterday = shiftDay(today, -1);
  // Un crédit de la veille et un débit du jour : la fin de période suit la ligne la plus récente, débits compris.
  const CSV = [
    "Date;Libellé;Montant",
    `${frenchDate(yesterday)};VIREMENT SARL DUPONT;1 200,00`,
    `${frenchDate(today)};PRELEVEMENT ABONNEMENT;-49,90`,
  ].join("\n");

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

  function upload(content: string | null, cookie: string | null = ownerCookie, filename = "releve.csv"): Promise<Response> {
    const form = new FormData();
    if (content !== null) form.append("file", new Blob([content], { type: "text/csv" }), filename);
    return fetch(`${app.baseUrl}/api/banking/imports`, {
      method: "POST",
      headers: cookie ? { cookie } : {},
      body: form,
    });
  }

  function list(cookie: string | null): Promise<Response> {
    return fetch(`${app.baseUrl}/api/banking/transactions`, { headers: cookie ? { cookie } : {} });
  }

  const countTransactions = (): Promise<number> => app.basePrisma.bankTransaction.count({ where: { orgId } });
  const countImports = (): Promise<number> => app.basePrisma.bankStatementImport.count({ where: { orgId } });

  beforeAll(async () => {
    app = await bootTestApp();

    const owner = await signup(app, "bk-owner");
    ownerCookie = owner.cookie;
    orgId = await createOrgFor(ownerCookie, "BankOrg");

    const member = await signup(app, "bk-member");
    await addMember(app, ownerCookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);
    memberCookie = member.cookie;

    const viewer = await signup(app, "bk-viewer");
    await addMember(app, ownerCookie, orgId, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, orgId);
    viewerCookie = viewer.cookie;

    const outsider = await signup(app, "bk-outsider");
    await createOrgFor(outsider.cookie, "OutsiderBankOrg");
    outsiderCookie = outsider.cookie;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("import (BANK-01, BANK-02)", () => {
    it("l'owner importe un CSV : seul le crédit devient une transaction, la fin de période suit la dernière ligne", async () => {
      const res = await upload(CSV);

      expect(res.status).toBe(200);
      const body = (await res.json()) as BankImportResultDto;
      expect(body).toMatchObject({
        format: "CSV",
        parsedCredits: 1,
        created: 1,
        duplicates: 0,
        skippedNonCredit: 1,
        periodTo: today,
      });
      expect(await countTransactions()).toBe(1);
      expect(await countImports()).toBe(1);
    });

    it("le même fichier une seconde fois ne crée aucune transaction : duplicates = nombre de crédits", async () => {
      const res = await upload(CSV);

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ parsedCredits: 1, created: 0, duplicates: 1 });
      expect(await countTransactions()).toBe(1);
      expect(await countImports()).toBe(2);
    });

    it("un fichier illisible : 400 avec le message traduit (jamais la clé), aucune ligne écrite", async () => {
      const transactionsBefore = await countTransactions();
      const importsBefore = await countImports();

      const res = await upload("Compte;Solde\nA;1\n");

      expect(res.status).toBe(400);
      const body = (await res.json()) as { message: string; i18nKey?: string };
      expect(body.message).toBe(frBanking.parse.csv_header_not_found);
      expect(body.i18nKey).toBeUndefined();
      expect(await countTransactions()).toBe(transactionsBefore);
      expect(await countImports()).toBe(importsBefore);
    });

    it("une ligne de montant illisible rejette tout l'import avec le numéro de ligne", async () => {
      const transactionsBefore = await countTransactions();

      const res = await upload(`Date;Libellé;Montant\n${frenchDate(today)};OK;10,00\n${frenchDate(today)};KO;abc\n`);

      expect(res.status).toBe(400);
      const body = (await res.json()) as { message: string };
      expect(body.message).toBe(frBanking.parse.csv_invalid_amount.replace("{line}", "3"));
      expect(await countTransactions()).toBe(transactionsBefore);
    });

    it("sans fichier : 400 avec le message traduit de banking.upload.no_file", async () => {
      const res = await upload(null);

      expect(res.status).toBe(400);
      expect(((await res.json()) as { message: string }).message).toBe(frBanking.upload.no_file);
    });
  });

  describe("droits (BANK-06)", () => {
    it("un member réel ne peut pas importer : 403", async () => {
      expect((await upload(CSV, memberCookie)).status).toBe(403);
    });

    it("un viewer ne peut pas importer : 403", async () => {
      expect((await upload(CSV, viewerCookie)).status).toBe(403);
    });

    it("un anonyme ne peut pas importer : 401", async () => {
      expect((await upload(CSV, null)).status).toBe(401);
    });

    it("l'owner lit la liste : montant à deux décimales, UNMATCHED, aucune suggestion, fraîcheur du relevé", async () => {
      const res = await list(ownerCookie);

      expect(res.status).toBe(200);
      const body = (await res.json()) as BankTransactionListDto;
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({
        valueDate: yesterday,
        amount: "1200.00",
        currency: "EUR",
        status: "UNMATCHED",
        matchKind: null,
        invoice: null,
        label: "VIREMENT SARL DUPONT",
      });
      expect(body.statementUpTo).toBe(today);
    });

    it("un member lit la liste : 200", async () => {
      expect((await list(memberCookie)).status).toBe(200);
    });

    it("un viewer ne lit pas la liste : 403 avec le message traduit de banking.read.forbidden, sans clé", async () => {
      const res = await list(viewerCookie);

      expect(res.status).toBe(403);
      const body = (await res.json()) as { message: string; i18nKey?: string };
      expect(body.message).toBe(frBanking.read.forbidden);
      expect(body.i18nKey).toBeUndefined();
    });

    it("un anonyme ne lit pas la liste : 401", async () => {
      expect((await list(null)).status).toBe(401);
    });

    it("un utilisateur d'une autre org ne voit aucune transaction (IDOR)", async () => {
      const res = await list(outsiderCookie);

      expect(res.status).toBe(200);
      const body = (await res.json()) as BankTransactionListDto;
      expect(body.items).toHaveLength(0);
      expect(body.statementUpTo).toBeNull();
    });

    it("un paramètre status inconnu : 400", async () => {
      const res = await fetch(`${app.baseUrl}/api/banking/transactions?status=NOPE`, { headers: { cookie: ownerCookie } });

      expect(res.status).toBe(400);
    });
  });
});
