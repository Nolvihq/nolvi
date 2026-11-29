import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { I18nService } from "nestjs-i18n";
import { bootTestApp } from "../test-app";

// Test d'INTÉGRATION des exports CSV comptables (PROFIT-04, D-15/D-16/D-18) — Postgres RÉEL, tables Better
// Auth réelles, AUCUN mock. Prouve : colonnes exactes, filtres (DRAFT/REJECTED/fenêtre), date Paris, format
// Excel FR (BOM, ';', CRLF, virgule), neutralisation des formules, avoirs numériques, aucune fuite de
// coût interne, isolation inter-organisations.
// Cap --maxWorkers=3 + purge Docker après suite (MEMORY.md).

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

const INVOICE_HEADER = "Numéro;Type;Date d'émission;Client;Montant HT;TVA;TTC;Statut;Facture corrigée";
const TIME_HEADER = "Date;Membre;Projet;Tâche;Durée (h);Taux horaire;Montant;Facturable;Statut facturation";
const INVOICE_HEADER_EN = "Number;Type;Issue date;Client;Amount excl. VAT;VAT;Total incl. VAT;Status;Corrected invoice";
const TIME_HEADER_EN = "Date;Member;Project;Task;Duration (h);Hourly rate;Amount;Billable;Billing status";

const APRIL = { from: "2026-04-01", to: "2026-04-30" };
const MARCH = { from: "2026-03-01", to: "2026-03-31" };
const FORMER_USER = "user-former-export";

type App = Awaited<ReturnType<typeof bootTestApp>>;

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function signup(baseUrl: string, label: string, name: string): Promise<{ cookie: string; userId: string }> {
  const res = await fetch(`${baseUrl}${SIGNUP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      acceptTerms: true,
      email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`,
      password: "Sup3r-Secret-Pw!",
      name,
    }),
  });
  expect([200, 201]).toContain(res.status);
  const body = (await res.json()) as { user: { id: string } };
  return { cookie: cookieFrom(res), userId: body.user.id };
}

async function createOrg(baseUrl: string, cookie: string, name: string): Promise<string> {
  const res = await fetch(`${baseUrl}${CREATE_ORG}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name, slug: `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
  });
  expect([200, 201]).toContain(res.status);
  const org = (await res.json()) as { id: string };
  await fetch(`${baseUrl}${SET_ACTIVE}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ organizationId: org.id }),
  });
  return org.id;
}

/** Vérifie BOM + décode ; renvoie les lignes (séparées par CRLF). */
function decode(buf: Buffer): string[] {
  expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const text = buf.toString("utf8").slice(1);
  expect(text).not.toMatch(/(?<!\r)\n/); // aucun LF seul : CRLF partout
  return text.split("\r\n");
}

describe("ExportsService: exports CSV comptables (real Postgres)", () => {
  let app: App;
  let service: InstanceType<typeof import("./exports.service").ExportsService>;

  let orgA: string;
  let orgB: string;
  let alice: { userId: string; cookie: string };
  let projectA: string;
  let projectB: string;
  let slug = 0;

  async function seedProject(orgId: string, title: string): Promise<string> {
    const n = ++slug;
    const contact = await app.forOrg(orgId).contact.create({
      data: { name: `Client ${n}`, email: `c-${n}@exp.test` } as never,
    });
    const deal = await app.forOrg(orgId).deal.create({
      data: { title: `Deal ${n}`, contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await app.forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: `Proposition ${n}`,
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await app.forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title,
        budgetSnapshot: { total: "1000.00" },
        hourlyRate: "80.00",
      } as never,
    });
    return (project as { id: string }).id;
  }

  async function addInvoice(
    orgId: string,
    o: {
      number: string | null;
      series?: "FA" | "AV";
      docType?: "INVOICE" | "CREDIT_NOTE";
      status: "DRAFT" | "ISSUED" | "PAID";
      issuedAt: string | null;
      buyerName?: string | null;
      clientOrgId?: string;
      ht: string;
      vat: string;
      ttc: string;
      correctedInvoiceId?: string;
    },
  ): Promise<string> {
    const inv = await app.basePrisma.invoice.create({
      data: {
        orgId,
        invoiceNumber: o.number,
        series: o.series ?? "FA",
        docType: o.docType ?? "INVOICE",
        status: o.status,
        issuedAt: o.issuedAt ? new Date(o.issuedAt) : null,
        buyerSnapshot: o.buyerName ? { name: o.buyerName } : undefined,
        clientOrgId: o.clientOrgId,
        htTotal: o.ht,
        vatTotal: o.vat,
        ttcTotal: o.ttc,
        correctedInvoiceId: o.correctedInvoiceId,
      },
    });
    return inv.id;
  }

  async function addEntry(
    orgId: string,
    projectId: string,
    userId: string,
    o: {
      date: string;
      minutes: number;
      status?: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
      billable?: boolean;
      taskId?: string;
      invoicedAt?: Date;
      // D-14 : crée une vraie facture liée (invoiceId + invoicedAt) du statut demandé
      invoiceStatus?: "DRAFT" | "ISSUED" | "PAID";
      // seed forcé : lie la saisie à une facture existante (ex. d'une autre org)
      invoiceId?: string;
      costRate?: string;
      description?: string | null;
    },
  ): Promise<void> {
    let invoiceId = o.invoiceId;
    let invoicedAt = o.invoicedAt;
    if (o.invoiceStatus !== undefined) {
      const linked = await app.basePrisma.invoice.create({
        data: { orgId, projectId, status: o.invoiceStatus },
      });
      invoiceId = linked.id;
      invoicedAt = invoicedAt ?? new Date("2026-03-20T10:00:00Z");
    }
    await app.basePrisma.timeEntry.create({
      data: {
        orgId,
        projectId,
        userId,
        taskId: o.taskId,
        date: new Date(o.date),
        durationMinutes: o.minutes,
        description: o.description === undefined ? "seed" : o.description,
        billable: o.billable ?? true,
        hourlyRate: "80.00",
        costRate: o.costRate,
        status: o.status ?? "APPROVED",
        invoicedAt,
        invoiceId,
      },
    });
  }

  beforeAll(async () => {
    app = await bootTestApp();
    const { ExportsService } = await import("./exports.service");
    service = new ExportsService(app._nestApp.get(I18nService));

    alice = await signup(app.baseUrl, "exp-alice", "Alice Martin");
    orgA = await createOrg(app.baseUrl, alice.cookie, "ExpOrgA");
    const ownerB = await signup(app.baseUrl, "exp-ownerB", "Owner B");
    orgB = await createOrg(app.baseUrl, ownerB.cookie, "ExpOrgB");

    // --- Factures ---
    const acme = await app.basePrisma.clientOrg.create({ data: { orgId: orgA, name: "ACME Registre" } });
    const beta = await app.basePrisma.clientOrg.create({ data: { orgId: orgA, name: "Beta" } });

    const inv1 = await addInvoice(orgA, {
      number: "FA-2026-0001",
      status: "ISSUED",
      issuedAt: "2026-03-31T22:30:00Z", // 01/04 00:30 à Paris (CEST)
      buyerName: "ACME; SAS",
      clientOrgId: acme.id,
      ht: "1234.50",
      vat: "246.90",
      ttc: "1481.40",
    });
    await addInvoice(orgA, {
      number: "FA-2026-0002",
      status: "PAID",
      issuedAt: "2026-03-10T10:00:00Z",
      clientOrgId: beta.id, // pas de buyerSnapshot -> repli sur ClientOrg.name
      ht: "100.00",
      vat: "20.00",
      ttc: "120.00",
    });
    await addInvoice(orgA, {
      number: "AV-2026-0001",
      series: "AV",
      docType: "CREDIT_NOTE",
      status: "ISSUED",
      issuedAt: "2026-04-05T08:00:00Z",
      buyerName: "ACME; SAS",
      ht: "-120.00",
      vat: "-24.00",
      ttc: "-144.00",
      correctedInvoiceId: inv1,
    });
    await addInvoice(orgA, {
      number: "FA-2026-0003",
      status: "ISSUED",
      issuedAt: "2026-04-10T09:00:00Z",
      buyerName: '=HYPERLINK("http://x")',
      ht: "50.00",
      vat: "10.00",
      ttc: "60.00",
    });
    await addInvoice(orgA, {
      number: "FA-2026-0004",
      status: "ISSUED",
      issuedAt: "2026-04-12T09:00:00Z", // ni snapshot ni ClientOrg -> client vide
      ht: "10.00",
      vat: "2.00",
      ttc: "12.00",
    });
    await addInvoice(orgA, { number: null, status: "DRAFT", issuedAt: null, ht: "999.00", vat: "0.00", ttc: "999.00" });
    await addInvoice(orgA, {
      number: "FA-2025-0099",
      status: "ISSUED",
      issuedAt: "2025-12-15T09:00:00Z",
      buyerName: "Hors fenêtre",
      ht: "1.00",
      vat: "0.20",
      ttc: "1.20",
    });
    await addInvoice(orgB, {
      number: "FA-2026-0777",
      status: "ISSUED",
      issuedAt: "2026-04-10T09:00:00Z",
      buyerName: "Autre org",
      ht: "777.00",
      vat: "0.00",
      ttc: "777.00",
    });

    // --- Saisies de temps ---
    projectA = await seedProject(orgA, "Refonte site");
    projectB = await seedProject(orgB, "Projet B");
    const task = await app.basePrisma.task.create({ data: { projectId: projectA, title: "Maquettes", position: 1 } });
    const formulaTask = await app.basePrisma.task.create({
      data: { projectId: projectA, title: "@SUM(A1)", position: 2 },
    });

    await addEntry(orgA, projectA, alice.userId, { date: "2026-03-15", minutes: 90, taskId: task.id, costRate: "77.77" });
    await addEntry(orgA, projectA, alice.userId, { date: "2026-03-15", minutes: 15, status: "SUBMITTED" });
    await addEntry(orgA, projectA, alice.userId, { date: "2026-03-16", minutes: 30, invoiceStatus: "ISSUED" });
    await addEntry(orgA, projectA, alice.userId, {
      date: "2026-03-17",
      minutes: 60,
      status: "DRAFT",
      billable: false,
      taskId: formulaTask.id,
    });
    // 20 min = 0,333... h : la durée affichée est arrondie à 0,33 h, le montant en découle (0,33 x 80 = 26,40)
    await addEntry(orgA, projectA, alice.userId, { date: "2026-03-18", minutes: 20 });
    await addEntry(orgA, projectA, alice.userId, { date: "2026-03-19", minutes: 600, status: "REJECTED" });
    await addEntry(orgA, projectA, FORMER_USER, { date: "2026-03-20", minutes: 60 });
    await addEntry(orgA, projectA, alice.userId, { date: "2026-02-28", minutes: 60 });
    await addEntry(orgA, projectA, alice.userId, { date: "2026-04-01", minutes: 60 });
    await addEntry(orgB, projectB, alice.userId, { date: "2026-03-15", minutes: 120 });
  }, 180_000);

  afterAll(async () => {
    await app?.stop();
  });

  describe("invoices", () => {
    it("en-tête exact, BOM, CRLF ; lignes FA/AV de la fenêtre triées par émission, DRAFT/hors fenêtre/autre org absents", async () => {
      const lines = decode(await service.exportInvoices(orgA, APRIL));
      expect(lines).toEqual([
        INVOICE_HEADER,
        'FA-2026-0001;FA;01/04/2026;"ACME; SAS";1234,50;246,90;1481,40;Émise;',
        'AV-2026-0001;AV;05/04/2026;"ACME; SAS";-120,00;-24,00;-144,00;Émise;FA-2026-0001',
        `FA-2026-0003;FA;10/04/2026;"'=HYPERLINK(""http://x"")";50,00;10,00;60,00;Émise;`,
        "FA-2026-0004;FA;12/04/2026;;10,00;2,00;12,00;Émise;",
      ]);
    });

    it("date d'émission = jour Paris : 31/03 22:30Z sort en avril, pas en mars", async () => {
      const march = decode(await service.exportInvoices(orgA, MARCH));
      expect(march).toEqual([INVOICE_HEADER, "FA-2026-0002;FA;10/03/2026;Beta;100,00;20,00;120,00;Payée;"]);
    });

    it("avoir : montants négatifs numériques (sans apostrophe) et facture corrigée renseignée", async () => {
      const lines = decode(await service.exportInvoices(orgA, APRIL));
      const credit = lines.find((l) => l.startsWith("AV-"));
      expect(credit).toContain(";-120,00;-24,00;-144,00;");
      expect(credit).not.toContain("'-");
      expect(credit?.endsWith(";FA-2026-0001")).toBe(true);
    });

    it("fenêtre vide -> en-tête seul", async () => {
      expect(decode(await service.exportInvoices(orgA, { from: "2024-01-01", to: "2024-01-31" }))).toEqual([
        INVOICE_HEADER,
      ]);
    });

    it("ISOLATION : l'org B ne voit que ses factures", async () => {
      const lines = decode(await service.exportInvoices(orgB, APRIL));
      expect(lines).toEqual([INVOICE_HEADER, "FA-2026-0777;FA;10/04/2026;Autre org;777,00;0,00;777,00;Émise;"]);
      expect((await service.exportInvoices(orgA, APRIL)).toString("utf8")).not.toContain("FA-2026-0777");
    });
  });

  describe("time entries", () => {
    it("en-tête D-18 exact (9 colonnes), pas de colonne de statut de saisie", async () => {
      const lines = decode(await service.exportTimeEntries(orgA, MARCH));
      expect(lines[0]).toBe(TIME_HEADER);
      expect(lines[0].split(";")).toHaveLength(9);
    });

    it("lignes exactes : taux/montant, facturé, non facturable, sans tâche, DRAFT/SUBMITTED présents, REJECTED absent", async () => {
      const lines = decode(await service.exportTimeEntries(orgA, MARCH));
      expect(lines).toEqual([
        TIME_HEADER,
        "15/03/2026;Alice Martin;Refonte site;Maquettes;1,50;80,00;120,00;Oui;Non facturé",
        "15/03/2026;Alice Martin;Refonte site;;0,25;80,00;20,00;Oui;Non facturé",
        "16/03/2026;Alice Martin;Refonte site;;0,50;80,00;40,00;Oui;Facturé",
        "17/03/2026;Alice Martin;Refonte site;'@SUM(A1);1,00;80,00;80,00;Non;Non facturé",
        "18/03/2026;Alice Martin;Refonte site;;0,33;80,00;26,40;Oui;Non facturé",
        `20/03/2026;${FORMER_USER};Refonte site;;1,00;80,00;80,00;Oui;Non facturé`,
      ]);
    });

    it("saisie sans description (D-08) : exportée sans erreur, en-tête 9 colonnes conservé", async () => {
      await addEntry(orgA, projectA, alice.userId, { date: "2026-05-12", minutes: 135, description: null });
      const lines = decode(await service.exportTimeEntries(orgA, { from: "2026-05-01", to: "2026-05-31" }));
      expect(lines).toEqual([
        TIME_HEADER,
        "12/05/2026;Alice Martin;Refonte site;;2,25;80,00;180,00;Oui;Non facturé",
      ]);
      expect(lines[0].split(";")).toHaveLength(9);
    });

    it("D-14 : ISSUED/PAID -> Facturé, DRAFT -> En brouillon, legacy sans invoiceId -> Non facturé", async () => {
      const day = (d: number) => `2026-06-${String(d).padStart(2, "0")}`;
      await addEntry(orgA, projectA, alice.userId, { date: day(1), minutes: 60, invoiceStatus: "ISSUED" });
      await addEntry(orgA, projectA, alice.userId, { date: day(2), minutes: 60, invoiceStatus: "PAID" });
      await addEntry(orgA, projectA, alice.userId, { date: day(3), minutes: 60, invoiceStatus: "DRAFT" });
      await addEntry(orgA, projectA, alice.userId, { date: day(4), minutes: 60, invoicedAt: new Date("2026-06-10T10:00:00Z") });
      await addEntry(orgA, projectA, alice.userId, { date: day(5), minutes: 60 });
      const lines = decode(await service.exportTimeEntries(orgA, { from: day(1), to: day(30) }));
      expect(lines).toEqual([
        TIME_HEADER,
        "01/06/2026;Alice Martin;Refonte site;;1,00;80,00;80,00;Oui;Facturé",
        "02/06/2026;Alice Martin;Refonte site;;1,00;80,00;80,00;Oui;Facturé",
        "03/06/2026;Alice Martin;Refonte site;;1,00;80,00;80,00;Oui;En brouillon",
        "04/06/2026;Alice Martin;Refonte site;;1,00;80,00;80,00;Oui;Non facturé",
        "05/06/2026;Alice Martin;Refonte site;;1,00;80,00;80,00;Oui;Non facturé",
      ]);
    });

    it("ISOLATION D-14 : facture ISSUED d'une autre org liée de force -> Non facturé", async () => {
      const foreign = await app.basePrisma.invoice.create({ data: { orgId: orgB, status: "ISSUED" } });
      await addEntry(orgA, projectA, alice.userId, {
        date: "2026-07-01",
        minutes: 60,
        invoiceId: foreign.id,
        invoicedAt: new Date("2026-07-02T10:00:00Z"),
      });
      const lines = decode(await service.exportTimeEntries(orgA, { from: "2026-07-01", to: "2026-07-31" }));
      expect(lines).toEqual([
        TIME_HEADER,
        "01/07/2026;Alice Martin;Refonte site;;1,00;80,00;80,00;Oui;Non facturé",
      ]);
    });

    it("aucun coût interne : 77,77 / 77.77 absents du fichier", async () => {
      const text = (await service.exportTimeEntries(orgA, MARCH)).toString("utf8");
      expect(text).not.toContain("77,77");
      expect(text).not.toContain("77.77");
    });

    it("bornes de fenêtre : 28/02 et 01/04 exclus d'une fenêtre mars (DATE sans décalage fuseau)", async () => {
      const text = (await service.exportTimeEntries(orgA, MARCH)).toString("utf8");
      expect(text).not.toContain("28/02/2026");
      expect(text).not.toContain("01/04/2026");
      const april = decode(await service.exportTimeEntries(orgA, APRIL));
      expect(april).toEqual([
        TIME_HEADER,
        "01/04/2026;Alice Martin;Refonte site;;1,00;80,00;80,00;Oui;Non facturé",
      ]);
    });

    it("ISOLATION : les saisies de l'org B n'apparaissent pas dans l'export de A (et inversement)", async () => {
      const a = (await service.exportTimeEntries(orgA, MARCH)).toString("utf8");
      expect(a).not.toContain("Projet B");
      const b = decode(await service.exportTimeEntries(orgB, MARCH));
      expect(b).toEqual([TIME_HEADER, "15/03/2026;Alice Martin;Projet B;;2,00;80,00;160,00;Oui;Non facturé"]);
    });
  });

  describe("langue (I18N-01, A-B26)", () => {
    it("factures en anglais : en-têtes et statuts anglais, montants et dates inchangés", async () => {
      const lines = decode(await service.exportInvoices(orgA, APRIL, "en"));
      expect(lines).toEqual([
        INVOICE_HEADER_EN,
        'FA-2026-0001;FA;01/04/2026;"ACME; SAS";1234,50;246,90;1481,40;Issued;',
        'AV-2026-0001;AV;05/04/2026;"ACME; SAS";-120,00;-24,00;-144,00;Issued;FA-2026-0001',
        `FA-2026-0003;FA;10/04/2026;"'=HYPERLINK(""http://x"")";50,00;10,00;60,00;Issued;`,
        "FA-2026-0004;FA;12/04/2026;;10,00;2,00;12,00;Issued;",
      ]);
      expect(decode(await service.exportInvoices(orgA, MARCH, "en"))).toEqual([
        INVOICE_HEADER_EN,
        "FA-2026-0002;FA;10/03/2026;Beta;100,00;20,00;120,00;Paid;",
      ]);
    });

    it("saisies de temps en anglais : en-têtes, Yes/No et statuts de facturation anglais", async () => {
      const lines = decode(await service.exportTimeEntries(orgA, MARCH, "en"));
      expect(lines[0]).toBe(TIME_HEADER_EN);
      expect(lines[0].split(";")).toHaveLength(9);
      expect(lines[1]).toBe("15/03/2026;Alice Martin;Refonte site;Maquettes;1,50;80,00;120,00;Yes;Not invoiced");
      expect(lines).toContain("16/03/2026;Alice Martin;Refonte site;;0,50;80,00;40,00;Yes;Invoiced");
      expect(lines).toContain("17/03/2026;Alice Martin;Refonte site;'@SUM(A1);1,00;80,00;80,00;No;Not invoiced");
    });

    it("sans langue précisée, le français reste celui d'avant", async () => {
      expect(decode(await service.exportInvoices(orgA, MARCH))[0]).toBe(INVOICE_HEADER);
      expect(decode(await service.exportTimeEntries(orgA, MARCH))[0]).toBe(TIME_HEADER);
    });

    it("téléchargement web : la langue de la requête choisit les en-têtes", async () => {
      const download = async (path: string, language?: string): Promise<string> => {
        const res = await fetch(`${app.baseUrl}/api/profitability/exports/${path}?from=2026-03-01&to=2026-03-31`, {
          headers: { cookie: alice.cookie, ...(language ? { "accept-language": language } : {}) },
        });
        expect(res.status).toBe(200);
        return decode(Buffer.from(await res.arrayBuffer()))[0];
      };

      expect(await download("invoices.csv", "en-GB,en;q=0.8")).toBe(INVOICE_HEADER_EN);
      expect(await download("time-entries.csv", "en")).toBe(TIME_HEADER_EN);
      expect(await download("invoices.csv", "fr-FR")).toBe(INVOICE_HEADER);
      expect(await download("time-entries.csv")).toBe(TIME_HEADER);
    });
  });
});
