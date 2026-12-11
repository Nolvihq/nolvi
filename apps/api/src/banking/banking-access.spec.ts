import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BankConfirmBatchResultDto, BankTransactionListDto, InvoiceDetailDto } from "@nolvi/shared";
import { parisToday } from "@nolvi/shared";
import frBanking from "../i18n/fr/banking.json";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-06 : rôles, IDOR et isolation sur tous les points d'entrée du rapprochement bancaire, plus le lien entre les
// chemins appelés par le web (entities/bank/api.ts) et les gestionnaires réels du contrôleur. Postgres RÉEL, rate limit
// ACTIF : les appels à /imports restent sous la limite de 10 par minute.

const CREATE_ORG = "/api/auth/organization/create";
const UNKNOWN_ID = "00000000-0000-4000-8000-0000000000aa";
const WEB_API_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../web/src/entities/bank/api.ts");
const EXPECTED_WEB_PATHS = [
  "/banking/imports",
  "/banking/transactions",
  "/banking/transactions/:id/confirm",
  "/banking/transactions/:id/ignore",
  "/banking/transactions/confirm-batch",
];

// Une ligne libre : HT 100, TVA 20 % -> TTC 120.
const LINES = [
  { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];

interface Actor {
  cookie: string;
  userId: string;
}

interface TestOrg extends Actor {
  orgId: string;
  clientId: string;
}

// Chemins /banking/... écrits dans le fichier des hooks web : chaîne ou gabarit, requête retirée, `${...}` -> :id,
// préfixe /api retiré.
function webBankingPaths(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/["'`](\/(?:api\/)?banking\/[^"'`]*)["'`]/g)) {
    const path = match[1].split("?")[0].replace(/\$\{[^}]*\}/g, ":id").replace(/^\/api/, "");
    found.add(path);
  }
  return [...found].sort();
}

describe("e2e BANK-06 : rôles, IDOR, isolation et chemins du web (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let owner: TestOrg;
  let outsider: TestOrg;
  let member: Actor;
  let viewer: Actor;
  let creditId: string;
  let invoiceId: string;

  async function newOrg(label: string): Promise<TestOrg> {
    const user = await signup(app, label);
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ name: label, slug: `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, user.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    return { cookie: user.cookie, userId: user.userId, orgId, clientId: await createIssuableClient(app, orgId) };
  }

  async function memberOf(label: string, role: "member" | "viewer"): Promise<Actor> {
    const user = await signup(app, label);
    await addMember(app, owner.cookie, owner.orgId, user.userId, role);
    await setActive(app, user.cookie, owner.orgId);
    return { cookie: user.cookie, userId: user.userId };
  }

  async function issuedInvoice(org: TestOrg): Promise<string> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: org.cookie },
      body: JSON.stringify({ dueDate: "2030-01-01T00:00:00.000Z", freeLines: LINES, clientOrgId: org.clientId }),
    });
    expect(draft.status).toBe(201);
    const id = ((await draft.json()) as { id: string }).id;
    const issue = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers: { cookie: org.cookie } });
    expect(issue.status).toBe(201);
    return id;
  }

  // Un crédit SUGGESTED de l'org owner, posé en base : les appels refusés n'ont rien à modifier ailleurs.
  async function seedCredit(org: TestOrg, targetInvoiceId: string): Promise<string> {
    const statement = await app.basePrisma.bankStatementImport.create({
      data: {
        orgId: org.orgId,
        format: "CSV",
        periodTo: new Date(`${parisToday(new Date())}T00:00:00.000Z`),
        creditCount: 1,
        createdById: org.userId,
      },
    });
    const credit = await app.basePrisma.bankTransaction.create({
      data: {
        orgId: org.orgId,
        importId: statement.id,
        valueDate: new Date(`${parisToday(new Date())}T00:00:00.000Z`),
        amountCents: 12_000,
        label: "VIR ACCES ORG A",
        fingerprint: `access-${org.orgId}`,
        status: "SUGGESTED",
        matchKind: "SAFE",
        invoiceId: targetInvoiceId,
      },
    });
    return credit.id;
  }

  const headersOf = (cookie: string | null): Record<string, string> => (cookie ? { cookie } : {});

  function post(path: string, body: unknown, cookie: string | null): Promise<Response> {
    return fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headersOf(cookie) },
      body: JSON.stringify(body),
    });
  }

  function importFile(cookie: string | null, withFile = true): Promise<Response> {
    const form = new FormData();
    if (withFile) form.append("file", new Blob(["Date;Libellé;Montant\n01/12/2026;VIR TEST;10,00\n"], { type: "text/csv" }), "releve.csv");
    return fetch(`${app.baseUrl}/api/banking/imports`, { method: "POST", headers: headersOf(cookie), body: form });
  }

  const confirm = (id: string, cookie: string | null) => post(`/api/banking/transactions/${id}/confirm`, {}, cookie);
  const ignore = (id: string, cookie: string | null) => post(`/api/banking/transactions/${id}/ignore`, {}, cookie);
  const batch = (ids: string[], cookie: string | null) => post("/api/banking/transactions/confirm-batch", { ids }, cookie);
  const list = (cookie: string | null) => fetch(`${app.baseUrl}/api/banking/transactions`, { headers: headersOf(cookie) });
  const messageOf = async (res: Response): Promise<string> => ((await res.json()) as { message: string }).message;

  beforeAll(async () => {
    // Rate limit actif (défaut de bootTestApp) : l'import de la spec reste à 10 appels ou moins.
    app = await bootTestApp();
    owner = await newOrg("AccessOwner");
    outsider = await newOrg("AccessOutsider");
    member = await memberOf("AccessMember", "member");
    viewer = await memberOf("AccessViewer", "viewer");
    invoiceId = await issuedInvoice(owner);
    creditId = await seedCredit(owner, invoiceId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("écritures réservées à l'owner (T-05-36)", () => {
    it.each([
      ["member", () => member.cookie, 403],
      ["viewer", () => viewer.cookie, 403],
      ["anonyme", () => null, 401],
    ])("%s : import, validation, lot et ignorer sont refusés (%#)", async (_label, cookieOf, status) => {
      const cookie = cookieOf();

      expect((await importFile(cookie)).status).toBe(status);
      expect((await confirm(creditId, cookie)).status).toBe(status);
      expect((await batch([creditId], cookie)).status).toBe(status);
      expect((await ignore(creditId, cookie)).status).toBe(status);

      const row = await app.basePrisma.bankTransaction.findUniqueOrThrow({ where: { id: creditId } });
      expect(row.status).toBe("SUGGESTED");
      expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("ISSUED");
    });
  });

  describe("lecture de la liste", () => {
    it("un viewer est refusé avec le message de banking.read.forbidden", async () => {
      const res = await list(viewer.cookie);

      expect(res.status).toBe(403);
      expect(await messageOf(res)).toBe(frBanking.read.forbidden);
    });

    it("un member lit la liste, un anonyme reçoit 401", async () => {
      const res = await list(member.cookie);

      expect(res.status).toBe(200);
      const body = (await res.json()) as BankTransactionListDto;
      expect(body.items.some((item) => item.id === creditId)).toBe(true);
      expect((await list(null)).status).toBe(401);
    });

    it("l'owner d'une autre org ne voit aucune ligne de l'org A", async () => {
      const res = await list(outsider.cookie);

      expect(res.status).toBe(200);
      const body = (await res.json()) as BankTransactionListDto;
      expect(body.items).toHaveLength(0);
      expect(body.total).toBe(0);
    });
  });

  describe("IDOR : un id d'une autre org", () => {
    it("valider ou ignorer le crédit d'une autre org : 404, rien ne change", async () => {
      const confirmed = await confirm(creditId, outsider.cookie);
      const ignored = await ignore(creditId, outsider.cookie);

      expect(confirmed.status).toBe(404);
      expect(await messageOf(confirmed)).toBe(frBanking.transactions.not_found);
      expect(ignored.status).toBe(404);
      const row = await app.basePrisma.bankTransaction.findUniqueOrThrow({ where: { id: creditId } });
      expect(row.status).toBe("SUGGESTED");
    });

    it("un invoiceId d'une autre org : 404 invoice_not_found, la facture d'origine est intacte", async () => {
      const foreignCredit = await seedCredit(outsider, await issuedInvoice(outsider));
      await app.basePrisma.bankTransaction.update({
        where: { id: foreignCredit },
        data: { status: "UNMATCHED", matchKind: null, invoiceId: null },
      });

      const res = await post(`/api/banking/transactions/${foreignCredit}/confirm`, { invoiceId }, outsider.cookie);

      expect(res.status).toBe(404);
      expect(await messageOf(res)).toBe(frBanking.transactions.invoice_not_found);
      expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("ISSUED");
    });

    it("un id d'une autre org dans un lot : élément en échec, pas d'effet chez l'org A", async () => {
      const res = await batch([creditId], outsider.cookie);

      expect(res.status).toBe(200);
      const body = (await res.json()) as BankConfirmBatchResultDto;
      expect(body).toMatchObject({ confirmed: 0, failed: 1 });
      const item = body.results[0];
      expect(item.ok).toBe(false);
      if (!item.ok) expect(item.message).toBe(frBanking.transactions.not_found);
      expect((await app.basePrisma.bankTransaction.findUniqueOrThrow({ where: { id: creditId } })).status).toBe("SUGGESTED");
    });
  });

  describe("les chemins appelés par le web atteignent un gestionnaire réel", () => {
    it("le fichier des hooks web n'appelle que les cinq chemins attendus", () => {
      expect(webBankingPaths(readFileSync(WEB_API_FILE, "utf8"))).toEqual(EXPECTED_WEB_PATHS);
    });

    it("chaque chemin répond par le gestionnaire bancaire, avec la méthode et le corps du web", async () => {
      expect((await list(owner.cookie)).status).toBe(200);

      const confirmed = await confirm(UNKNOWN_ID, owner.cookie);
      expect(confirmed.status).toBe(404);
      expect(await messageOf(confirmed)).toBe(frBanking.transactions.not_found);

      const ignored = await ignore(UNKNOWN_ID, owner.cookie);
      expect(ignored.status).toBe(404);
      expect(await messageOf(ignored)).toBe(frBanking.transactions.not_found);

      const grouped = await batch([UNKNOWN_ID], owner.cookie);
      expect(grouped.status).toBe(200);
      expect(((await grouped.json()) as BankConfirmBatchResultDto).failed).toBe(1);

      const noFile = await importFile(owner.cookie, false);
      expect(noFile.status).toBe(400);
      expect(await messageOf(noFile)).toBe(frBanking.upload.no_file);
    });
  });

  describe("l'état bancaire d'une facture reste lisible par un viewer", () => {
    it("GET /api/invoices/:id renvoie `bank` (dates et booléens seulement)", async () => {
      const res = await fetch(`${app.baseUrl}/api/invoices/${invoiceId}`, { headers: { cookie: viewer.cookie } });

      expect(res.status).toBe(200);
      const body = (await res.json()) as InvoiceDetailDto;
      expect(body.bank).toBeDefined();
      for (const value of Object.values(body.bank)) {
        expect(["string", "boolean"].includes(typeof value) || value === null).toBe(true);
      }
    });
  });
});
