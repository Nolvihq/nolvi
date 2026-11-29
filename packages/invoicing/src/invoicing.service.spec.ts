import Decimal from "decimal.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../tests/setup/migrations";
import { parisToday } from "@kessel/shared";

// Test d'INTÉGRATION du service de facturation (INV-01/02/03/05, TIME-07) — real Postgres via
// Testcontainers, AUCUN mock. Prouve les invariants critiques du write-path facturation :
//   - createDraft assemble une facture DRAFT depuis 3 sources (budget projet, temps facturable, lignes
//     libres) dans UNE $transaction forOrg, en réclamant atomiquement les entrées de temps encore libres ;
//   - POOL "bill-what-you-can" (CONTEXT Q1) : réclamer un id déjà facturé le SAUTE (aucun 409) ;
//   - deux factures concurrentes sur le MÊME pool obtiennent des lots DISJOINTS (aucun double-billing) ;
//   - deleteDraft relâche les verrous TimeEntry (invoicedAt/invoiceId -> null) ;
//   - updateDraft/deleteDraft d'une facture ISSUED -> 403 (immuable, INV-05) ;
//   - IDOR : createDraft sur un projectId d'une autre org -> 404.
// Le schéma est poussé sur le Postgres réel AVANT les assertions. DATABASE_URL est fixé sur l'URI du
// conteneur AVANT l'import dynamique du service + du client @kessel/db.


const ORG_A = "org-invoicing-A";
const ORG_B = "org-invoicing-B";

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type InvoicingServiceCtor = typeof import("./invoicing.service").InvoicingService;
type InvoiceIssueServiceCtor = typeof import("./invoice-issue.service").InvoiceIssueService;
type CreditNoteServiceCtor = typeof import("./credit-note.service").CreditNoteService;

describe("InvoicingService: createDraft mixte + claim atomique POOL + immuabilité (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let service: InstanceType<InvoicingServiceCtor>;
  let issueService: InstanceType<InvoiceIssueServiceCtor>;
  let creditNoteService: InstanceType<CreditNoteServiceCtor>;

  let projectAId: string;

  // Crée une entrée de temps APPROVED billable non facturée (verrouillable). Retourne son id.
  async function seedEntry(
    orgId: string,
    projectId: string,
    opts?: {
      minutes?: number;
      billable?: boolean;
      status?: string;
      description?: string | null;
      taskId?: string | null;
    },
  ): Promise<string> {
    const e = await forOrg(orgId).timeEntry.create({
      data: {
        projectId,
        userId: "user-A",
        date: new Date("2026-07-01"),
        durationMinutes: opts?.minutes ?? 90,
        description: opts && "description" in opts ? opts.description : "Travail facturable",
        taskId: opts?.taskId ?? null,
        billable: opts?.billable ?? true,
        hourlyRate: "100.00",
        status: opts?.status ?? "APPROVED",
      } as never,
    });
    return (e as { id: string }).id;
  }

  beforeAll(async () => {
    pg = await startPostgres();

    applyMigrations(pg.uri);

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg, basePrisma, closeDb } = await import("@kessel/db"));
    const { InvoicingService } = await import("./invoicing.service");
    service = new InvoicingService();
    const { InvoiceIssueService } = await import("./invoice-issue.service");
    const { CreditNoteService } = await import("./credit-note.service");
    issueService = new InvoiceIssueService();
    creditNoteService = new CreditNoteService();

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-inv-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-inv-b" } });

    // Chaîne FK org-A : Contact -> Deal -> Proposal -> Project (budgetSnapshot + hourlyRate).
    const contactA = await forOrg(ORG_A).contact.create({
      data: { name: "Client A", email: "a@org-a.test" } as never,
    });
    const dealA = await forOrg(ORG_A).deal.create({
      data: { title: "Deal A", contactId: (contactA as { id: string }).id, status: "WON" } as never,
    });
    const proposalA = await forOrg(ORG_A).proposal.create({
      data: {
        dealId: (dealA as { id: string }).id,
        title: "Proposition A",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const projectA = await forOrg(ORG_A).project.create({
      data: {
        dealId: (dealA as { id: string }).id,
        proposalId: (proposalA as { id: string }).id,
        title: "Project A",
        budgetSnapshot: {
          total: "1500.00",
          currency: "EUR",
          signedAt: "2026-01-01T00:00:00.000Z",
          lines: [
            { label: "Design", qty: "1", unitPrice: "1000.00", lineTotal: "1000.00" },
            { label: "Dev", qty: "5", unitPrice: "100.00", lineTotal: "500.00" },
          ],
        },
        hourlyRate: "100.00",
      } as never,
    });
    projectAId = (projectA as { id: string }).id;
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  describe("createDraft", () => {
    it("budget: matérialise les lignes du budgetSnapshot en lignes BUDGET, DRAFT, invoiceNumber null", async () => {
      const inv = await service.createDraft(ORG_A, "user-A", {
        projectId: projectAId,
        budgetLines: true,
      });

      expect(inv.status).toBe("DRAFT");
      expect(inv.invoiceNumber).toBeNull();
      expect(inv.projectId).toBe(projectAId);
      const budget = inv.lines.filter((l) => l.sourceType === "BUDGET");
      expect(budget).toHaveLength(2);
      expect(budget.map((l) => l.description)).toEqual(["Design", "Dev"]);
      // Prisma.Decimal normalise "1000.00" -> "1000", "1" -> "1".
      expect(budget[0]).toMatchObject({ quantity: "1", unitPrice: "1000" });
      expect(budget[1]).toMatchObject({ quantity: "5", unitPrice: "100" });
    });

    it("time: réclame les entrées APPROVED billable libres et pose invoicedAt/invoiceId (claim atomique)", async () => {
      const id1 = await seedEntry(ORG_A, projectAId, { minutes: 90 }); // 1.5h
      const id2 = await seedEntry(ORG_A, projectAId, { minutes: 120 }); // 2h

      const inv = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id1, id2] });

      const timeLines = inv.lines.filter((l) => l.sourceType === "TIME");
      expect(timeLines).toHaveLength(2);
      expect(timeLines.every((l) => l.unitPrice === "100")).toBe(true);
      const qtys = timeLines.map((l) => l.quantity).sort();
      expect(qtys).toEqual(["1.5", "2"]);
      expect(timeLines.map((l) => l.timeEntryId).sort()).toEqual([id1, id2].sort());

      // Les entrées sont désormais verrouillées (invoicedAt non-null, invoiceId = facture).
      const e1 = await forOrg(ORG_A).timeEntry.findFirst({ where: { id: id1 } });
      expect((e1 as { invoicedAt: Date | null }).invoicedAt).not.toBeNull();
      expect((e1 as { invoiceId: string | null }).invoiceId).toBe(inv.id);
    });

    it("time sans description : libelle 'Projet - JJ/MM/AAAA' (D-08, jamais vide)", async () => {
      const id = await seedEntry(ORG_A, projectAId, { description: null });
      const inv = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id] });
      const line = inv.lines.find((l) => l.timeEntryId === id);
      expect(line?.description).toBe("Project A - 01/07/2026");
    });

    it("time sans description avec tache : libelle 'Projet - Tache - JJ/MM/AAAA'", async () => {
      const task = await basePrisma.task.create({
        data: { projectId: projectAId, title: "Design", position: 0 },
      });
      const id = await seedEntry(ORG_A, projectAId, { description: null, taskId: task.id });
      const inv = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id] });
      const line = inv.lines.find((l) => l.timeEntryId === id);
      expect(line?.description).toBe("Project A - Design - 01/07/2026");
    });

    it("time avec description : libelle conserve verbatim", async () => {
      const id = await seedEntry(ORG_A, projectAId, { description: "Atelier" });
      const inv = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id] });
      expect(inv.lines.find((l) => l.timeEntryId === id)?.description).toBe("Atelier");
    });

    it("sans échéance saisie : jour de Paris + 30 jours à minuit UTC (D-16, L441-10)", async () => {
      const inv = await service.createDraft(ORG_A, "user-A", {
        freeLines: [{ sourceType: "FREE", description: "Forfait", quantity: "1", unitPrice: "10.00", vatRate: 0.2, position: 0 }],
      });
      const expected = new Date(`${parisToday(new Date())}T00:00:00.000Z`);
      expected.setUTCDate(expected.getUTCDate() + 30);
      expect(inv.dueDate).toBe(expected.toISOString());
    });

    it("avec échéance saisie : la date est conservée telle quelle (D-16)", async () => {
      const inv = await service.createDraft(ORG_A, "user-A", {
        dueDate: "2027-01-15",
        freeLines: [{ sourceType: "FREE", description: "Forfait", quantity: "1", unitPrice: "10.00", vatRate: 0.2, position: 0 }],
      });
      expect(inv.dueDate).toBe("2027-01-15T00:00:00.000Z");
    });

    it("free: ajoute les lignes libres verbatim en sourceType FREE", async () => {
      const inv = await service.createDraft(ORG_A, "user-A", {
        freeLines: [
          {
            sourceType: "FREE",
            description: "Forfait mise en ligne",
            quantity: "1",
            unitPrice: "250.00",
            vatRate: 0.2,
            position: 0,
          },
        ],
      });
      const free = inv.lines.filter((l) => l.sourceType === "FREE");
      expect(free).toHaveLength(1);
      expect(free[0]).toMatchObject({ description: "Forfait mise en ligne", quantity: "1", unitPrice: "250" });
    });

    it("IDOR : createDraft sur un projectId d'une AUTRE org -> NotFoundException (404)", async () => {
      await expect(
        service.createDraft(ORG_B, "user-B", { projectId: projectAId, budgetLines: true }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("POOL : réclamer un id DÉJÀ facturé le saute (aucun 409, facture bâtie sur le sous-ensemble libre)", async () => {
      const id = await seedEntry(ORG_A, projectAId, { minutes: 60 });

      // Première facture réclame l'entrée.
      const inv1 = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id] });
      expect(inv1.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(1);

      // Deuxième facture réclame le MÊME id (déjà pris) : aucune exception, 0 ligne TIME.
      const inv2 = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id] });
      expect(inv2.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(0);
    });

    it("non-facturable/non-approuvée : une entrée DRAFT ou non-billable n'est jamais réclamée", async () => {
      const draftEntry = await seedEntry(ORG_A, projectAId, { status: "DRAFT" });
      const nonBillable = await seedEntry(ORG_A, projectAId, { billable: false });

      const inv = await service.createDraft(ORG_A, "user-A", {
        projectId: projectAId,
        timeEntryIds: [draftEntry, nonBillable],
      });
      expect(inv.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(0);
    });
  });

  describe("updateDraft / deleteDraft", () => {
    it("updateDraft remplace les lignes FREE et met à jour dueDate (draft-only)", async () => {
      const inv = await service.createDraft(ORG_A, "user-A", {
        freeLines: [
          { sourceType: "FREE", description: "Ancienne ligne", quantity: "1", unitPrice: "100.00", vatRate: 0.2, position: 0 },
        ],
      });

      const updated = await service.updateDraft(ORG_A, inv.id, {
        dueDate: "2026-08-31",
        freeLines: [
          { sourceType: "FREE", description: "Nouvelle ligne A", quantity: "2", unitPrice: "50.00", vatRate: 0.2, position: 0 },
          { sourceType: "FREE", description: "Nouvelle ligne B", quantity: "1", unitPrice: "75.00", vatRate: 0.1, position: 1 },
        ],
      });

      const free = updated.lines.filter((l) => l.sourceType === "FREE");
      expect(free).toHaveLength(2);
      expect(free.map((l) => l.description).sort()).toEqual(["Nouvelle ligne A", "Nouvelle ligne B"]);
      expect(updated.dueDate).not.toBeNull();
    });

    it("deleteDraft relâche les verrous TimeEntry : l'entrée redevient sélectionnable (invoicedAt null)", async () => {
      const id = await seedEntry(ORG_A, projectAId, { minutes: 90 });
      const inv = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id] });
      expect(inv.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(1);

      await service.deleteDraft(ORG_A, inv.id);

      // La facture n'existe plus, et l'entrée est déverrouillée.
      const gone = await forOrg(ORG_A).invoice.findFirst({ where: { id: inv.id } });
      expect(gone).toBeNull();
      const entry = await forOrg(ORG_A).timeEntry.findFirst({ where: { id } });
      expect((entry as { invoicedAt: Date | null }).invoicedAt).toBeNull();
      expect((entry as { invoiceId: string | null }).invoiceId).toBeNull();

      // Preuve de re-sélectionnabilité : une nouvelle facture peut la réclamer à nouveau.
      const inv2 = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id] });
      expect(inv2.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(1);
    });

    it("WR-06 : quantité TIME à 4 décimales (1 min -> 0.0167, 7 -> 0.1167, 90 -> 1.5)", async () => {
      const ids = [
        await seedEntry(ORG_A, projectAId, { minutes: 1 }),
        await seedEntry(ORG_A, projectAId, { minutes: 7 }),
        await seedEntry(ORG_A, projectAId, { minutes: 90 }),
      ];
      const inv = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: ids });
      const byEntry = new Map(inv.lines.map((l) => [l.timeEntryId, l]));
      expect(byEntry.get(ids[0])?.quantity).toBe("0.0167");
      expect(byEntry.get(ids[1])?.quantity).toBe("0.1167");
      expect(byEntry.get(ids[2])?.quantity).toBe("1.5");
      // 1 min à 100 EUR/h : 1.67 EUR (avant : 2.00).
      const l0 = byEntry.get(ids[0])!;
      expect(new Decimal(l0.quantity).mul(l0.unitPrice).toDecimalPlaces(2).toString()).toBe("1.67");
    });

    it("immuabilité (INV-05) : updateDraft et deleteDraft d'une facture ISSUED -> 403", async () => {
      const inv = await service.createDraft(ORG_A, "user-A", {
        freeLines: [
          { sourceType: "FREE", description: "Ligne", quantity: "1", unitPrice: "10.00", vatRate: 0.2, position: 0 },
        ],
      });
      // Simuler l'émission (Plan 04) : flip DRAFT -> ISSUED.
      await forOrg(ORG_A).invoice.update({ where: { id: inv.id }, data: { status: "ISSUED" } as never });

      await expect(service.updateDraft(ORG_A, inv.id, { dueDate: "2026-09-01" })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.deleteDraft(ORG_A, inv.id)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("CR-03 : deleteDraft concurrent d'une émission ne supprime jamais la facture ISSUED (verrous intacts)", async () => {
      const id = await seedEntry(ORG_A, projectAId, { minutes: 60 });
      const inv = await service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [id] });

      let deletion: Promise<void> | undefined;
      await forOrg(ORG_A).$transaction(async (tx) => {
        await tx.invoice.update({ where: { id: inv.id }, data: { status: "ISSUED" } as never });
        // Lancé pendant que l'émission tient le verrou de ligne, non committée.
        deletion = service.deleteDraft(ORG_A, inv.id);
        deletion.catch(() => undefined);
        await new Promise((r) => setTimeout(r, 200));
      });

      await expect(deletion).rejects.toBeInstanceOf(ForbiddenException);
      const still = await forOrg(ORG_A).invoice.findFirst({ where: { id: inv.id } });
      expect((still as { status: string } | null)?.status).toBe("ISSUED");
      const entry = await forOrg(ORG_A).timeEntry.findFirst({ where: { id } });
      expect((entry as { invoicedAt: Date | null }).invoicedAt).not.toBeNull();
      expect((entry as { invoiceId: string | null }).invoiceId).toBe(inv.id);
    });

    it("updateDraft / deleteDraft d'une facture inexistante -> 404", async () => {
      const ghost = "00000000-0000-0000-0000-000000000000";
      await expect(service.updateDraft(ORG_A, ghost, { dueDate: "2026-09-01" })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service.deleteDraft(ORG_A, ghost)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // === Phase 7 : TVA réelle des lignes BUDGET/TIME + édition du taux par ligne (D-06/D-07/D-08, A4) ===

  let phase7Seq = 0;

  // Org dédiée (régime / taux par défaut choisis) + projet signé portant un budgetSnapshot.
  // snapshotVatRate absent -> ancien snapshot sans vatRate par ligne.
  async function seedPhase7Project(opts: {
    regime?: "NORMAL" | "FRANCHISE" | "INTRACOM";
    defaultVatRate?: string;
    snapshotVatRate?: string;
    // D-11 : snapshot TTC (paiements Stripe en TTC) et lignes de budget personnalisées (multi-taux).
    snapshotTtcTotal?: string;
    snapshotLines?: { label: string; qty: string; unitPrice: string; lineTotal: string; vatRate?: string }[];
  }): Promise<{ orgId: string; projectId: string }> {
    const n = ++phase7Seq;
    const orgId = `org-p7-${n}`;
    await basePrisma.organization.create({
      data: {
        id: orgId,
        name: `Org P7 ${n}`,
        slug: orgId,
        vatRegime: opts.regime ?? "NORMAL",
        defaultVatRate: opts.defaultVatRate ?? "0.2",
        vatNumber: "FR12345678901",
        country: "FR",
        // Identité vendeur complète : les avoirs de ce bloc passent la garde légale (LEGAL-04).
        siret: "55210055400005",
        legalStreet: "1 rue de la Paix",
        legalPostalCode: "75002",
        legalCity: "Paris",
      } as never,
    });
    const contact = await forOrg(orgId).contact.create({ data: { name: "Client", email: `c${n}@p7.test` } as never });
    const deal = await forOrg(orgId).deal.create({
      data: { title: "Deal", contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: "Prop",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: "Projet P7",
        budgetSnapshot: {
          total: "1000.00",
          currency: "EUR",
          signedAt: "2026-01-01T00:00:00.000Z",
          ...(opts.snapshotTtcTotal ? { ttcTotal: opts.snapshotTtcTotal } : {}),
          lines: opts.snapshotLines ?? [
            {
              label: "Design",
              qty: "1",
              unitPrice: "1000.00",
              lineTotal: "1000.00",
              ...(opts.snapshotVatRate ? { vatRate: opts.snapshotVatRate } : {}),
            },
          ],
        },
        hourlyRate: "100.00",
      } as never,
    });
    return { orgId, projectId: (project as { id: string }).id };
  }

  // Second projet signé dans une org existante (cas « saisie d'un autre projet de la même org »).
  // Client acheteur à l'identité complète (garde légale de l'avoir, LEGAL-04).
  async function seedCompleteClient(orgId: string): Promise<string> {
    const client = (await forOrg(orgId).clientOrg.create({
      data: {
        name: "ACME SARL",
        siren: "552100554",
        country: "FR",
        street: "10 avenue des Champs",
        postalCode: "69001",
        city: "Lyon",
      } as never,
    })) as { id: string };
    return client.id;
  }

  async function seedPhase7ProjectIn(orgId: string): Promise<string> {
    const n = ++phase7Seq;
    const contact = await forOrg(orgId).contact.create({ data: { name: "Client 2", email: `c${n}@p7.test` } as never });
    const deal = await forOrg(orgId).deal.create({
      data: { title: "Deal 2", contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: "Prop 2",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: "Projet P7 bis",
        budgetSnapshot: { total: "0.00", currency: "EUR", signedAt: "2026-01-01T00:00:00.000Z", lines: [] },
        hourlyRate: "100.00",
      } as never,
    });
    return (project as { id: string }).id;
  }

  describe("v1.3 P2 : catégorie d'opération et adresse de livraison du brouillon (D-05, D-12)", () => {
    const LEGAL_ORG = "org-inv-legal-draft";
    const freeLine = {
      sourceType: "FREE" as const,
      description: "Ligne",
      quantity: "1",
      unitPrice: "10.00",
      vatRate: 0.2,
      position: 0,
    };
    const address = { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "FR" };

    beforeAll(async () => {
      await basePrisma.organization.create({
        data: { id: LEGAL_ORG, name: "Org legal", slug: "org-inv-legal-draft", vatRegime: "NORMAL" } as never,
      });
    });

    it("un brouillon reçoit la catégorie par défaut de l'org, figée ensuite", async () => {
      const first = await service.createDraft(LEGAL_ORG, "user", { freeLines: [freeLine] });
      expect(first.operationCategory).toBe("SERVICES");

      await basePrisma.organization.update({
        where: { id: LEGAL_ORG },
        data: { defaultOperationCategory: "GOODS" } as never,
      });
      const second = await service.createDraft(LEGAL_ORG, "user", { freeLines: [freeLine] });
      expect(second.operationCategory).toBe("GOODS");

      await basePrisma.organization.update({
        where: { id: LEGAL_ORG },
        data: { defaultOperationCategory: "MIXED" } as never,
      });
      const reread = await forOrg(LEGAL_ORG).invoice.findFirst({ where: { id: second.id } });
      expect((reread as { operationCategory: string }).operationCategory).toBe("GOODS");
      await basePrisma.organization.update({
        where: { id: LEGAL_ORG },
        data: { defaultOperationCategory: "SERVICES" } as never,
      });
    });

    it("updateDraft pose catégorie GOODS et adresse de livraison", async () => {
      const inv = await service.createDraft(LEGAL_ORG, "user", { freeLines: [freeLine] });
      const updated = await service.updateDraft(LEGAL_ORG, inv.id, {
        operationCategory: "GOODS",
        deliveryAddress: address,
      });
      expect(updated.operationCategory).toBe("GOODS");
      expect(updated.deliveryAddress).toEqual(address);
    });

    it("passer en SERVICES efface l'adresse de livraison", async () => {
      const inv = await service.createDraft(LEGAL_ORG, "user", { freeLines: [freeLine] });
      await service.updateDraft(LEGAL_ORG, inv.id, { operationCategory: "MIXED", deliveryAddress: address });

      const updated = await service.updateDraft(LEGAL_ORG, inv.id, { operationCategory: "SERVICES" });

      expect(updated.operationCategory).toBe("SERVICES");
      expect(updated.deliveryAddress).toBeNull();
    });

    it("une adresse patchée sur une catégorie SERVICES n'est jamais conservée", async () => {
      const inv = await service.createDraft(LEGAL_ORG, "user", { freeLines: [freeLine] });
      const updated = await service.updateDraft(LEGAL_ORG, inv.id, { deliveryAddress: address });
      expect(updated.deliveryAddress).toBeNull();
    });

    it("deliveryAddress null efface l'adresse d'un brouillon GOODS", async () => {
      const inv = await service.createDraft(LEGAL_ORG, "user", { freeLines: [freeLine] });
      await service.updateDraft(LEGAL_ORG, inv.id, { operationCategory: "GOODS", deliveryAddress: address });
      const updated = await service.updateDraft(LEGAL_ORG, inv.id, { deliveryAddress: null });
      expect(updated.operationCategory).toBe("GOODS");
      expect(updated.deliveryAddress).toBeNull();
    });

    it("défense en profondeur : adresse tableau, champ vide ou non-chaîne, catégorie null -> 400, base inchangée", async () => {
      const inv = await service.createDraft(LEGAL_ORG, "user", { freeLines: [freeLine] });
      await service.updateDraft(LEGAL_ORG, inv.id, { operationCategory: "GOODS", deliveryAddress: address });
      const bad = [
        { deliveryAddress: [address] },
        { deliveryAddress: [] },
        { deliveryAddress: { ...address, street: "" } },
        { deliveryAddress: { ...address, country: undefined } },
        { deliveryAddress: { ...address, city: 12 } },
        { deliveryAddress: "texte" },
        { operationCategory: null },
      ];
      for (const patch of bad) {
        await expect(service.updateDraft(LEGAL_ORG, inv.id, patch as never)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
      const row = (await forOrg(LEGAL_ORG).invoice.findFirst({ where: { id: inv.id } })) as {
        operationCategory: string;
        deliveryAddress: unknown;
      };
      expect(row.operationCategory).toBe("GOODS");
      expect(row.deliveryAddress).toEqual(address);
    });

    it("patch catégorie/adresse sur une facture ISSUED -> 403, rien ne change", async () => {
      const inv = await service.createDraft(LEGAL_ORG, "user", { freeLines: [freeLine] });
      await forOrg(LEGAL_ORG).invoice.update({ where: { id: inv.id }, data: { status: "ISSUED" } as never });

      await expect(
        service.updateDraft(LEGAL_ORG, inv.id, { operationCategory: "GOODS" }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      const row = await forOrg(LEGAL_ORG).invoice.findFirst({ where: { id: inv.id } });
      expect((row as { operationCategory: string }).operationCategory).toBe("SERVICES");
    });
  });

  describe("Phase 7 — TVA réelle (D-06/D-07/D-08)", () => {
    it("NORMAL : la ligne BUDGET porte le taux du snapshot (0.1)", async () => {
      const { orgId, projectId } = await seedPhase7Project({ snapshotVatRate: "0.1" });
      const inv = await service.createDraft(orgId, "user", { projectId, budgetLines: true });
      expect(inv.lines.filter((l) => l.sourceType === "BUDGET").map((l) => l.vatRate)).toEqual(["0.1"]);
    });

    it("NORMAL : ancien snapshot sans vatRate -> taux par défaut de l'org (BUDGET et TIME)", async () => {
      const { orgId, projectId } = await seedPhase7Project({ defaultVatRate: "0.055" });
      const entryId = await seedEntry(orgId, projectId);
      const inv = await service.createDraft(orgId, "user", {
        projectId,
        budgetLines: true,
        timeEntryIds: [entryId],
      });
      expect(inv.lines.find((l) => l.sourceType === "BUDGET")?.vatRate).toBe("0.055");
      expect(inv.lines.find((l) => l.sourceType === "TIME")?.vatRate).toBe("0.055");
    });

    it("FRANCHISE et INTRACOM : lignes BUDGET et TIME à 0 même si le snapshot dit 0.2 (A4)", async () => {
      for (const regime of ["FRANCHISE", "INTRACOM"] as const) {
        const { orgId, projectId } = await seedPhase7Project({ regime, snapshotVatRate: "0.2" });
        const entryId = await seedEntry(orgId, projectId);
        const inv = await service.createDraft(orgId, "user", {
          projectId,
          budgetLines: true,
          timeEntryIds: [entryId],
        });
        expect(inv.lines.find((l) => l.sourceType === "BUDGET")?.vatRate).toBe("0");
        expect(inv.lines.find((l) => l.sourceType === "TIME")?.vatRate).toBe("0");
      }
    });

    it("NORMAL — FREE : le taux fourni par l'utilisateur reste inchangé", async () => {
      const { orgId } = await seedPhase7Project({});
      const inv = await service.createDraft(orgId, "user", {
        freeLines: [
          { sourceType: "FREE", description: "Libre", quantity: "1", unitPrice: "10", vatRate: 0.1, position: 0 },
        ],
      });
      expect(inv.lines[0].vatRate).toBe("0.1");
      const updated = await service.updateDraft(orgId, inv.id, {
        freeLines: [
          { sourceType: "FREE", description: "Libre", quantity: "1", unitPrice: "10", vatRate: 0.055, position: 0 },
        ],
      });
      expect(updated.lines.find((l) => l.sourceType === "FREE")?.vatRate).toBe("0.055");
    });

    describe("D-20 : lignes FREE à 0 hors régime NORMAL", () => {
      const freeAt20 = {
        sourceType: "FREE" as const,
        description: "Libre",
        quantity: "1",
        unitPrice: "10",
        vatRate: 0.2,
        position: 0,
      };

      it("FRANCHISE et INTRACOM : createDraft et updateDraft forcent le taux FREE à 0", async () => {
        for (const regime of ["FRANCHISE", "INTRACOM"] as const) {
          const { orgId } = await seedPhase7Project({ regime });
          const inv = await service.createDraft(orgId, "user", { freeLines: [freeAt20] });
          expect(inv.lines.find((l) => l.sourceType === "FREE")?.vatRate).toBe("0");

          const updated = await service.updateDraft(orgId, inv.id, { freeLines: [freeAt20] });
          expect(updated.lines.find((l) => l.sourceType === "FREE")?.vatRate).toBe("0");
          const rows = await basePrisma.invoiceLine.findMany({ where: { invoiceId: inv.id, sourceType: "FREE" } });
          expect(rows.map((r) => r.vatRate.toString())).toEqual(["0"]);
        }
      });

      it("bascule NORMAL -> FRANCHISE : le PATCH suivant remplace les lignes FREE par des lignes à 0", async () => {
        const { orgId } = await seedPhase7Project({});
        const inv = await service.createDraft(orgId, "user", { freeLines: [freeAt20] });
        expect(inv.lines.find((l) => l.sourceType === "FREE")?.vatRate).toBe("0.2");
        await basePrisma.organization.update({ where: { id: orgId }, data: { vatRegime: "FRANCHISE" } });

        const updated = await service.updateDraft(orgId, inv.id, { freeLines: [freeAt20] });
        expect(updated.lines.find((l) => l.sourceType === "FREE")?.vatRate).toBe("0");
      });
    });

    async function seedDraftWithTime(): Promise<{ orgId: string; projectId: string; invId: string; timeLineId: string }> {
      const { orgId, projectId } = await seedPhase7Project({});
      const entryId = await seedEntry(orgId, projectId);
      const inv = await service.createDraft(orgId, "user", { projectId, timeEntryIds: [entryId] });
      return { orgId, projectId, invId: inv.id, timeLineId: inv.lines.find((l) => l.sourceType === "TIME")!.id };
    }

    it("updateDraft lineVatRates : modifie le taux d'une ligne TIME ; lineId d'une autre facture ignoré", async () => {
      const { orgId, projectId, invId, timeLineId } = await seedDraftWithTime();
      const otherEntry = await seedEntry(orgId, projectId);
      const other = await service.createDraft(orgId, "user", { projectId, timeEntryIds: [otherEntry] });
      const otherLineId = other.lines[0].id;

      const updated = await service.updateDraft(orgId, invId, {
        lineVatRates: [
          { lineId: timeLineId, vatRate: 0.1 },
          { lineId: otherLineId, vatRate: 0.055 },
        ],
      });
      expect(updated.lines.find((l) => l.id === timeLineId)?.vatRate).toBe("0.1");
      const otherLine = await basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: otherLineId } });
      expect(otherLine.vatRate.toString()).toBe("0.2");
    });

    it("updateDraft : lineVatRates et freeLines dans le même patch préservent les deux effets", async () => {
      const { orgId, invId, timeLineId } = await seedDraftWithTime();
      const updated = await service.updateDraft(orgId, invId, {
        lineVatRates: [{ lineId: timeLineId, vatRate: 0.055 }],
        freeLines: [
          { sourceType: "FREE", description: "Libre", quantity: "1", unitPrice: "10", vatRate: 0.2, position: 0 },
        ],
      });
      expect(updated.lines.find((l) => l.id === timeLineId)?.vatRate).toBe("0.055");
      expect(updated.lines.filter((l) => l.sourceType === "FREE")).toHaveLength(1);
    });

    it("updateDraft lineVatRates sur facture ISSUED -> 403", async () => {
      const { orgId, invId, timeLineId } = await seedDraftWithTime();
      await forOrg(orgId).invoice.update({ where: { id: invId }, data: { status: "ISSUED" } as never });
      await expect(
        service.updateDraft(orgId, invId, { lineVatRates: [{ lineId: timeLineId, vatRate: 0.1 }] }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    describe("CR-03 : lineVatRates refusé hors régime NORMAL (A4, D-08)", () => {
      it("FRANCHISE et INTRACOM : updateDraft lineVatRates -> BadRequestException, taux inchangé", async () => {
        for (const regime of ["FRANCHISE", "INTRACOM"] as const) {
          const { orgId, projectId } = await seedPhase7Project({ regime });
          const entryId = await seedEntry(orgId, projectId);
          const inv = await service.createDraft(orgId, "user", { projectId, timeEntryIds: [entryId] });
          const lineId = inv.lines.find((l) => l.sourceType === "TIME")!.id;

          await expect(
            service.updateDraft(orgId, inv.id, { lineVatRates: [{ lineId, vatRate: 0.2 }] }),
          ).rejects.toBeInstanceOf(BadRequestException);

          const line = await basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: lineId } });
          expect(line.vatRate.toString()).toBe("0");
        }
      });

      it("bascule NORMAL -> FRANCHISE après création : 400, aucun effet partiel (dueDate et taux inchangés)", async () => {
        const { orgId, invId, timeLineId } = await seedDraftWithTime();
        await service.updateDraft(orgId, invId, { lineVatRates: [{ lineId: timeLineId, vatRate: 0.2 }] });
        const before = await basePrisma.invoice.findUniqueOrThrow({ where: { id: invId } });
        await basePrisma.organization.update({ where: { id: orgId }, data: { vatRegime: "FRANCHISE" } });

        await expect(
          service.updateDraft(orgId, invId, {
            dueDate: "2027-01-01T00:00:00.000Z",
            lineVatRates: [{ lineId: timeLineId, vatRate: 0.1 }],
          }),
        ).rejects.toBeInstanceOf(BadRequestException);

        const line = await basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: timeLineId } });
        expect(line.vatRate.toString()).toBe("0.2");
        const after = await basePrisma.invoice.findUniqueOrThrow({ where: { id: invId } });
        expect(after.dueDate?.toISOString() ?? null).toBe(before.dueDate?.toISOString() ?? null);
      });

      it("FRANCHISE sans lineVatRates (ou tableau vide) : patch accepté", async () => {
        const { orgId, projectId } = await seedPhase7Project({ regime: "FRANCHISE" });
        const entryId = await seedEntry(orgId, projectId);
        const inv = await service.createDraft(orgId, "user", { projectId, timeEntryIds: [entryId] });

        await expect(
          service.updateDraft(orgId, inv.id, { dueDate: "2027-01-01T00:00:00.000Z" }),
        ).resolves.toBeDefined();
        await expect(service.updateDraft(orgId, inv.id, { lineVatRates: [] })).resolves.toBeDefined();
      });
    });

    describe("règle de cohérence des groupes TVA (D-07/D-11)", () => {
      async function seedDraftWithBudgetAndTime(): Promise<{
        orgId: string;
        invId: string;
        budgetLineId: string;
        timeLineId: string;
      }> {
        const { orgId, projectId } = await seedPhase7Project({});
        const entryId = await seedEntry(orgId, projectId);
        const inv = await service.createDraft(orgId, "user", {
          projectId,
          budgetLines: true,
          timeEntryIds: [entryId],
        });
        return {
          orgId,
          invId: inv.id,
          budgetLineId: inv.lines.find((l) => l.sourceType === "BUDGET")!.id,
          timeLineId: inv.lines.find((l) => l.sourceType === "TIME")!.id,
        };
      }

      // Forme d'une ligne de déduction D-11 (plan 07-12) : BUDGET, quantité négative, prix positif.
      async function seedDeduction(invId: string): Promise<string> {
        const row = await basePrisma.invoiceLine.create({
          data: {
            invoiceId: invId,
            sourceType: "BUDGET",
            description: "Déduction acompte",
            quantity: "-1",
            unitPrice: "100",
            vatRate: "0.2",
            position: 99,
          },
        });
        return row.id;
      }

      it("brouillon SANS déduction : une ligne BUDGET est modifiable", async () => {
        const { orgId, invId, budgetLineId } = await seedDraftWithBudgetAndTime();
        const updated = await service.updateDraft(orgId, invId, {
          lineVatRates: [{ lineId: budgetLineId, vatRate: 0.1 }],
        });
        expect(updated.lines.find((l) => l.id === budgetLineId)?.vatRate).toBe("0.1");
      });

      it("ligne de déduction ciblée -> 400, aucune ligne modifiée (rollback)", async () => {
        const { orgId, invId, timeLineId } = await seedDraftWithBudgetAndTime();
        const deductionId = await seedDeduction(invId);
        const err = await service
          .updateDraft(orgId, invId, {
            lineVatRates: [
              { lineId: timeLineId, vatRate: 0.1 },
              { lineId: deductionId, vatRate: 0.1 },
            ],
          })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as Error).message).toBe("Le taux d'une ligne de déduction d'acompte n'est pas modifiable.");
        const time = await basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: timeLineId } });
        expect(time.vatRate.toString()).toBe("0.2");
      });

      it("déduction présente : ligne BUDGET positive ciblée -> 400, ligne TIME ciblée -> accepté", async () => {
        const { orgId, invId, budgetLineId, timeLineId } = await seedDraftWithBudgetAndTime();
        await seedDeduction(invId);
        const err = await service
          .updateDraft(orgId, invId, { lineVatRates: [{ lineId: budgetLineId, vatRate: 0.1 }] })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as Error).message).toBe(
          "Le taux des lignes budget est verrouillé : des acomptes déduits en dépendent.",
        );
        const updated = await service.updateDraft(orgId, invId, {
          lineVatRates: [{ lineId: timeLineId, vatRate: 0.1 }],
        });
        expect(updated.lines.find((l) => l.id === timeLineId)?.vatRate).toBe("0.1");
      });
    });
  });

  // === Phase 7 : gardes double facturation (D-09 budget déjà facturé, D-10 saisies hors projet) ===

  describe("Phase 7 — gardes D-09 / D-10", () => {
    const BUDGET_MESSAGE = "Le budget du projet est déjà facturé.";

    async function conflictOf(promise: Promise<unknown>): Promise<ConflictException> {
      const err = await promise.then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ConflictException);
      return err as ConflictException;
    }

    it("D-09 : budget déjà sur un brouillon -> 409 { message, invoiceId }", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const first = await service.createDraft(orgId, "user", { projectId, budgetLines: true });

      const err = await conflictOf(service.createDraft(orgId, "user", { projectId, budgetLines: true }));
      expect(err.getResponse()).toMatchObject({
        message: BUDGET_MESSAGE,
        invoiceId: first.id,
        code: "BUDGET_ALREADY_BILLED",
      });
    });

    it("D-09 : idem si la facture existante est ISSUED ou PAID", async () => {
      for (const status of ["ISSUED", "PAID"] as const) {
        const { orgId, projectId } = await seedPhase7Project({});
        const first = await service.createDraft(orgId, "user", { projectId, budgetLines: true });
        await forOrg(orgId).invoice.update({ where: { id: first.id }, data: { status } as never });

        const err = await conflictOf(service.createDraft(orgId, "user", { projectId, budgetLines: true }));
        expect(err.getResponse()).toMatchObject({ message: BUDGET_MESSAGE, invoiceId: first.id });
      }
    });

    it("D-09 : après un avoir, le budget peut être refacturé (les lignes miroir de l'avoir ne bloquent pas)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const clientOrgId = await seedCompleteClient(orgId);
      const first = await service.createDraft(orgId, "user", { projectId, budgetLines: true, clientOrgId });
      await issueService.issueInvoice(orgId, first.id);
      await creditNoteService.createCreditNote(orgId, first.id);

      const again = await service.createDraft(orgId, "user", { projectId, budgetLines: true });
      expect(again.lines.filter((l) => l.sourceType === "BUDGET")).toHaveLength(1);
    });

    it("D-09 : facture existante sans ligne BUDGET (temps seul) -> le budget reste facturable", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const entryId = await seedEntry(orgId, projectId);
      await service.createDraft(orgId, "user", { projectId, timeEntryIds: [entryId] });

      const budget = await service.createDraft(orgId, "user", { projectId, budgetLines: true });
      expect(budget.lines.filter((l) => l.sourceType === "BUDGET")).toHaveLength(1);
    });

    it("D-09 : sans budgetLines alors que le budget est facturé -> accepté (temps / libre)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      await service.createDraft(orgId, "user", { projectId, budgetLines: true });
      const entryId = await seedEntry(orgId, projectId);

      const inv = await service.createDraft(orgId, "user", { projectId, timeEntryIds: [entryId] });
      expect(inv.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(1);
    });

    it("D-09 concurrence : 2 créations budget simultanées -> exactement 1 succès et 1 ConflictException", async () => {
      const { orgId, projectId } = await seedPhase7Project({});

      const results = await Promise.allSettled([
        service.createDraft(orgId, "user", { projectId, budgetLines: true }),
        service.createDraft(orgId, "user", { projectId, budgetLines: true }),
      ]);

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
      expect(await basePrisma.invoice.count({ where: { orgId, projectId } })).toBe(1);
    });

    it("D-10 : saisie d'un autre projet de la même org -> 400, aucune facture créée, saisie libre", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const otherProjectId = await seedPhase7ProjectIn(orgId);
      const foreignEntry = await seedEntry(orgId, otherProjectId);
      const before = await basePrisma.invoice.count({ where: { orgId } });

      await expect(
        service.createDraft(orgId, "user", { projectId, timeEntryIds: [foreignEntry] }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(await basePrisma.invoice.count({ where: { orgId } })).toBe(before);
      const entry = await basePrisma.timeEntry.findUniqueOrThrow({ where: { id: foreignEntry } });
      expect(entry.invoicedAt).toBeNull();
    });

    it("D-10 : saisies sur une facture sans projet -> 400", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const entryId = await seedEntry(orgId, projectId);
      await expect(service.createDraft(orgId, "user", { timeEntryIds: [entryId] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it("D-10 : id introuvable ou d'une autre org -> ignoré silencieusement (pas d'oracle d'existence)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const foreign = await seedPhase7Project({});
      const foreignEntry = await seedEntry(foreign.orgId, foreign.projectId);

      const inv = await service.createDraft(orgId, "user", {
        projectId,
        timeEntryIds: [foreignEntry, "00000000-0000-4000-8000-000000000000"],
      });
      expect(inv.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(0);
      const entry = await basePrisma.timeEntry.findUniqueOrThrow({ where: { id: foreignEntry } });
      expect(entry.invoicedAt).toBeNull();
    });
  });

  // === Phase 3 (v1.3) : reprise des acomptes sur la facture finale (D-07, D-09, D-18, C-06, Pitfall 13) ===
  // Remplace la déduction implicite de la phase 7 : sans depositRefs, aucun acompte n'est déduit.

  describe("Phase 3 — reprise explicite des acomptes (DEP-02)", () => {
    let paymentSeq = 0;

    // Acompte v1.1 sans facture (legacyUninvoiced), encaissé à paidAt.
    async function seedLegacyPayment(
      orgId: string,
      projectId: string | null,
      opts: {
        kind?: "DEPOSIT" | "BALANCE" | "INVOICE";
        status?: "PENDING" | "PAID" | "FAILED";
        amountCents: number;
        paidAt?: string;
      },
    ): Promise<{ kind: "PAYMENT"; id: string }> {
      const row = await basePrisma.payment.create({
        data: {
          orgId,
          projectId,
          stripePaymentIntentId: `pi_p3_${++paymentSeq}`,
          kind: opts.kind ?? "DEPOSIT",
          status: opts.status ?? "PAID",
          amountCents: opts.amountCents,
          legacyUninvoiced: true,
          paidAt: new Date(opts.paidAt ?? "2026-03-15T10:00:00Z"),
        },
      });
      return { kind: "PAYMENT", id: row.id };
    }

    // Facture d'acompte ÉMISE (numéro, date) : HT donné par taux, client complet pour passer la garde légale.
    async function seedIssuedDeposit(
      orgId: string,
      projectId: string,
      amounts: { ht: string; rate: string }[] = [{ ht: "800.00", rate: "0.2" }],
    ): Promise<{ ref: { kind: "INVOICE"; id: string }; invoiceNumber: string }> {
      const payment = await basePrisma.payment.create({
        data: {
          orgId,
          projectId,
          stripePaymentIntentId: `pi_p3_${++paymentSeq}`,
          kind: "DEPOSIT",
          status: "PAID",
          amountCents: 96000,
          paidAt: new Date("2026-03-15T10:00:00Z"),
        },
      });
      const draft = await basePrisma.invoice.create({
        data: {
          orgId,
          projectId,
          clientOrgId: await seedCompleteClient(orgId),
          docType: "INVOICE",
          series: "FA",
          status: "DRAFT",
          depositPaymentId: payment.id,
          depositSnapshot: { collectedAt: "2026-03-15T10:00:00.000Z", collectedCents: 96000, gapCents: 0 },
          lines: {
            create: amounts.map((a, i) => ({
              sourceType: "DEPOSIT",
              description: "Acompte",
              quantity: "1",
              unitPrice: a.ht,
              vatRate: a.rate,
              position: i,
            })),
          },
        } as never,
      });
      const issued = await issueService.issueInvoice(orgId, draft.id);
      return { ref: { kind: "INVOICE", id: draft.id }, invoiceNumber: issued.invoiceNumber! };
    }

    const BUDGET_1000 = [{ label: "Forfait", qty: "1", unitPrice: "1000.00", lineTotal: "1000.00", vatRate: "0.2" }];
    const BUDGET_1800 = [{ label: "Forfait", qty: "1", unitPrice: "1800.00", lineTotal: "1800.00", vatRate: "0.2" }];
    const freeLine = (unitPrice: string, vatRate = 0.2) => ({
      sourceType: "FREE" as const,
      description: "Prestation",
      quantity: "1",
      unitPrice,
      vatRate,
      position: 0,
    });
    const reprisesOf = <L extends { sourceType: string }>(inv: { lines: L[] }): L[] =>
      inv.lines.filter((l) => l.sourceType === "DEPOSIT");
    const pricesOf = (inv: { lines: { sourceType: string; unitPrice: string }[] }): string[] =>
      reprisesOf(inv).map((l) => new Decimal(l.unitPrice).toFixed(2));

    async function unavailableCode(promise: Promise<unknown>): Promise<unknown> {
      const err = await promise.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      return (err as ConflictException).getResponse();
    }

    describe("facture de budget (D-07)", () => {
      it("budget 1000 HT + acompte facturé 800 : ligne DEPOSIT quantité -1, prix 800.00, liée ; à l'émission HT 200.00, TVA 40.00, TTC 240.00", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const clientOrgId = await seedCompleteClient(orgId);

        const inv = await service.createDraft(orgId, "user", {
          projectId,
          budgetLines: true,
          clientOrgId,
          depositRefs: [deposit.ref],
        });

        const [reprise] = reprisesOf(inv);
        expect(reprisesOf(inv)).toHaveLength(1);
        expect(reprise).toMatchObject({ quantity: "-1", vatRate: "0.2", sourceType: "DEPOSIT" });
        expect(new Decimal(reprise.unitPrice).toFixed(2)).toBe("800.00");
        expect(reprise.description).toMatch(
          new RegExp(`^Reprise acompte ${deposit.invoiceNumber} du \\d{2}/\\d{2}/\\d{4} \\(TVA 20 %\\)$`),
        );
        const stored = await basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: reprise.id } });
        expect(stored.depositInvoiceId).toBe(deposit.ref.id);
        expect(stored.depositPaymentId).toBeNull();

        const issued = await issueService.issueInvoice(orgId, inv.id);
        expect(new Decimal(issued.htTotal!).toFixed(2)).toBe("200.00");
        expect(new Decimal(issued.vatTotal!).toFixed(2)).toBe("40.00");
        expect(new Decimal(issued.ttcTotal!).toFixed(2)).toBe("240.00");
      });

      it("le budget reste facturable après un acompte facturé (une facture d'acompte ne déclenche pas D-09)", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        await seedIssuedDeposit(orgId, projectId);

        const inv = await service.createDraft(orgId, "user", { projectId, budgetLines: true });

        expect(inv.lines.filter((l) => l.sourceType === "BUDGET")).toHaveLength(1);
      });

      it("acompte historique sélectionné : reprise 360.00 HT liée au paiement, libellé date, TTC, taux et part HT (D-18)", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotTtcTotal: "2160.00", snapshotLines: BUDGET_1800 });
        const ref = await seedLegacyPayment(orgId, projectId, { amountCents: 43200 });

        const inv = await service.createDraft(orgId, "user", { projectId, budgetLines: true, depositRefs: [ref] });

        const [reprise] = reprisesOf(inv);
        expect(pricesOf(inv)).toEqual(["360.00"]);
        expect(reprise.description).toBe(
          "Reprise acompte versé le 15/03/2026 (432,00 € TTC ; part HT reprise à 20 % : 360,00 €)",
        );
        const stored = await basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: reprise.id } });
        expect(stored.depositPaymentId).toBe(ref.id);
        expect(stored.depositInvoiceId).toBeNull();
      });

      it("budget multi-taux (600 @20 % + 400 @10 %) : une reprise par taux, TTC = budget - paiement à 1 centime près", async () => {
        const { orgId, projectId } = await seedPhase7Project({
          snapshotTtcTotal: "1160.00",
          snapshotLines: [
            { label: "A", qty: "1", unitPrice: "600.00", lineTotal: "600.00", vatRate: "0.2" },
            { label: "B", qty: "1", unitPrice: "400.00", lineTotal: "400.00", vatRate: "0.1" },
          ],
        });
        const clientOrgId = await seedCompleteClient(orgId);
        const ref = await seedLegacyPayment(orgId, projectId, { amountCents: 23200 });

        const inv = await service.createDraft(orgId, "user", { projectId, budgetLines: true, clientOrgId, depositRefs: [ref] });

        const byRate = Object.fromEntries(reprisesOf(inv).map((l) => [l.vatRate, new Decimal(l.unitPrice).toFixed(2)]));
        expect(byRate).toEqual({ "0.1": "80.00", "0.2": "120.00" });
        const issued = await issueService.issueInvoice(orgId, inv.id);
        const gap = new Decimal(issued.ttcTotal!).minus(new Decimal("1160.00").minus("232.00")).abs();
        expect(gap.lte("0.01")).toBe(true);
      });

      it("acomptes repris pour tout le budget : facture nette à zéro, émissible", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotTtcTotal: "2160.00", snapshotLines: BUDGET_1800 });
        const clientOrgId = await seedCompleteClient(orgId);
        const first = await seedLegacyPayment(orgId, projectId, { amountCents: 43200 });
        const second = await seedLegacyPayment(orgId, projectId, { amountCents: 172800, paidAt: "2026-04-02T08:00:00Z" });

        const inv = await service.createDraft(orgId, "user", {
          projectId,
          budgetLines: true,
          clientOrgId,
          depositRefs: [first, second],
        });
        expect(pricesOf(inv)).toEqual(["360.00", "1440.00"]);

        const issued = await issueService.issueInvoice(orgId, inv.id);
        expect(new Decimal(issued.htTotal!).toFixed(2)).toBe("0.00");
        expect(new Decimal(issued.ttcTotal!).toFixed(2)).toBe("0.00");
      });

      it("org FRANCHISE : reprise à TVA 0", async () => {
        const { orgId, projectId } = await seedPhase7Project({
          regime: "FRANCHISE",
          snapshotTtcTotal: "1800.00",
          snapshotLines: [{ label: "Forfait", qty: "1", unitPrice: "1800.00", lineTotal: "1800.00" }],
        });
        const ref = await seedLegacyPayment(orgId, projectId, { amountCents: 43200 });

        const inv = await service.createDraft(orgId, "user", { projectId, budgetLines: true, depositRefs: [ref] });

        const [line] = reprisesOf(inv);
        expect(line.vatRate).toBe("0");
        expect(new Decimal(line.unitPrice).toFixed(2)).toBe("432.00");
      });
    });

    describe("sélection explicite (D-09)", () => {
      it("sans depositRefs, le paiement encaissé du projet n'est plus déduit", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotTtcTotal: "2160.00", snapshotLines: BUDGET_1800 });
        await seedLegacyPayment(orgId, projectId, { amountCents: 43200 });
        await seedIssuedDeposit(orgId, projectId);

        const inv = await service.createDraft(orgId, "user", { projectId, budgetLines: true });

        expect(inv.lines).toHaveLength(1);
        expect(inv.lines[0].sourceType).toBe("BUDGET");
      });

      it("facture de temps avec reprise plafonnée à la base : aucune ligne BUDGET, budget facturable ensuite, reste au suivant", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const entryId = await seedEntry(orgId, projectId);

        const time = await service.createDraft(orgId, "user", {
          projectId,
          timeEntryIds: [entryId],
          depositRefs: [deposit.ref],
        });
        expect(time.lines.filter((l) => l.sourceType === "BUDGET")).toHaveLength(0);
        expect(pricesOf(time)).toEqual(["150.00"]);

        const budget = await service.createDraft(orgId, "user", {
          projectId,
          budgetLines: true,
          depositRefs: [deposit.ref],
        });
        expect(pricesOf(budget)).toEqual(["650.00"]);
        expect(await service.listAvailableDeposits(orgId, projectId)).toEqual([]);
      });

      it("facture libre à 5,5 % et acompte à 20 % : aucune ligne, sélection conservée ; passer la ligne à 20 % crée la reprise", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);

        const draft = await service.createDraft(orgId, "user", {
          projectId,
          freeLines: [freeLine("500.00", 0.055)],
          depositRefs: [deposit.ref],
        });
        expect(reprisesOf(draft)).toHaveLength(0);
        const stored = await basePrisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
        expect(stored.depositSelection).toEqual([deposit.ref]);

        const updated = await service.updateDraft(orgId, draft.id, { freeLines: [freeLine("500.00", 0.2)] });

        expect(pricesOf(updated)).toEqual(["500.00"]);
      });

      it("baisse des lignes libres sous le montant repris : reprise réduite à la base, reste rendu disponible", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", {
          projectId,
          freeLines: [freeLine("1000.00")],
          depositRefs: [deposit.ref],
        });
        expect(pricesOf(draft)).toEqual(["800.00"]);

        const updated = await service.updateDraft(orgId, draft.id, { freeLines: [freeLine("300.00")] });

        expect(pricesOf(updated)).toEqual(["300.00"]);
        const [available] = await service.listAvailableDeposits(orgId, projectId);
        expect(available.remainingHt).toBe("500.00");
      });

      it("hausse des lignes libres : la reprise remonte jusqu'au reste de l'acompte", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", {
          projectId,
          freeLines: [freeLine("300.00")],
          depositRefs: [deposit.ref],
        });

        const updated = await service.updateDraft(orgId, draft.id, { freeLines: [freeLine("5000.00")] });

        expect(pricesOf(updated)).toEqual(["800.00"]);
      });

      it("deleteDraft libère la réservation par cascade", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", {
          projectId,
          freeLines: [freeLine("300.00")],
          depositRefs: [deposit.ref],
        });
        expect((await service.listAvailableDeposits(orgId, projectId))[0].remainingHt).toBe("500.00");

        await service.deleteDraft(orgId, draft.id);

        expect((await service.listAvailableDeposits(orgId, projectId))[0].remainingHt).toBe("800.00");
      });

      it("un avoir sur la facture finale rend l'acompte de nouveau proposé, sans écriture", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const clientOrgId = await seedCompleteClient(orgId);
        const draft = await service.createDraft(orgId, "user", {
          projectId,
          budgetLines: true,
          clientOrgId,
          depositRefs: [deposit.ref],
        });
        const issued = await issueService.issueInvoice(orgId, draft.id);
        expect(await service.listAvailableDeposits(orgId, projectId)).toEqual([]);

        await creditNoteService.createCreditNote(orgId, issued.id);

        const [available] = await service.listAvailableDeposits(orgId, projectId);
        expect(available.remainingHt).toBe("800.00");
        const again = await service.createDraft(orgId, "user", { projectId, budgetLines: true, depositRefs: [deposit.ref] });
        expect(pricesOf(again)).toEqual(["800.00"]);
      });
    });

    describe("références refusées (T-3-18)", () => {
      it("référence inconnue, consommée, d'un autre projet ou d'une autre org : 409 DEPOSIT_UNAVAILABLE, aucune facture créée", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const consumed = await seedIssuedDeposit(orgId, projectId);
        await service.createDraft(orgId, "user", {
          projectId,
          freeLines: [freeLine("5000.00")],
          depositRefs: [consumed.ref],
        });
        const otherProjectId = await seedPhase7ProjectIn(orgId);
        const otherProject = await seedIssuedDeposit(orgId, otherProjectId);
        const foreign = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const otherOrg = await seedIssuedDeposit(foreign.orgId, foreign.projectId);
        const before = await basePrisma.invoice.count({ where: { orgId } });

        for (const ref of [
          { kind: "INVOICE" as const, id: "00000000-0000-4000-8000-000000000000" },
          consumed.ref,
          otherProject.ref,
          otherOrg.ref,
          { kind: "PAYMENT" as const, id: "00000000-0000-4000-8000-000000000001" },
        ]) {
          const body = await unavailableCode(
            service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("10.00")], depositRefs: [ref] }),
          );
          expect(body).toMatchObject({ code: "DEPOSIT_UNAVAILABLE" });
        }

        expect(await basePrisma.invoice.count({ where: { orgId } })).toBe(before);
      });

      it("une référence valide parmi d'autres refusées : tout est refusé", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const valid = await seedIssuedDeposit(orgId, projectId);

        const body = await unavailableCode(
          service.createDraft(orgId, "user", {
            projectId,
            freeLines: [freeLine("10.00")],
            depositRefs: [valid.ref, { kind: "INVOICE", id: "00000000-0000-4000-8000-000000000000" }],
          }),
        );

        expect(body).toMatchObject({ code: "DEPOSIT_UNAVAILABLE" });
      });

      it("depositRefs sans projectId : 400", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);

        await expect(
          service.createDraft(orgId, "user", { freeLines: [freeLine("10.00")], depositRefs: [deposit.ref] }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it("référence dupliquée : dédoublonnée, une seule ligne de reprise", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);

        const inv = await service.createDraft(orgId, "user", {
          projectId,
          freeLines: [freeLine("5000.00")],
          depositRefs: [deposit.ref, deposit.ref],
        });

        expect(pricesOf(inv)).toEqual(["800.00"]);
      });

      it("plus de 50 références : 400, rien n'est verrouillé ni créé", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const refs = Array.from({ length: 51 }, (_, i) => ({
          kind: "INVOICE" as const,
          id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        }));

        await expect(
          service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("10.00")], depositRefs: refs }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it("forme de référence invalide : 400", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });

        await expect(
          service.createDraft(orgId, "user", {
            projectId,
            freeLines: [freeLine("10.00")],
            depositRefs: [{ kind: "OTHER", id: "x" } as never],
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    describe("concurrence (C-06, T-3-17)", () => {
      it("deux créations parallèles sur le même acompte de 1000, bases 800 et 800 : 800 puis 200", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId, [{ ht: "1000.00", rate: "0.2" }]);

        const results = await Promise.all([
          service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("800.00")], depositRefs: [deposit.ref] }),
          service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("800.00")], depositRefs: [deposit.ref] }),
        ]);

        expect(results.flatMap(pricesOf).sort()).toEqual(["200.00", "800.00"]);
        const stored = await basePrisma.invoiceLine.findMany({ where: { depositInvoiceId: deposit.ref.id } });
        const total = stored.reduce((sum, l) => sum.plus(l.unitPrice.toString()), new Decimal(0));
        expect(total.toFixed(2)).toBe("1000.00");
      });

      it("avoir de l'acompte et création d'une reprise en parallèle : jamais les deux", async () => {
        for (let i = 0; i < 4; i++) {
          const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
          const deposit = await seedIssuedDeposit(orgId, projectId);

          const [credit, draft] = await Promise.allSettled([
            creditNoteService.createCreditNote(orgId, deposit.ref.id),
            service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("5000.00")], depositRefs: [deposit.ref] }),
          ]);

          expect([credit.status, draft.status].filter((s) => s === "fulfilled")).toHaveLength(1);
          if (credit.status === "rejected") {
            expect(((credit.reason as ConflictException).getResponse() as { code: string }).code).toBe("DEPOSIT_CITED");
          } else {
            expect(((draft as PromiseRejectedResult).reason as ConflictException).getResponse()).toMatchObject({
              code: "DEPOSIT_UNAVAILABLE",
            });
          }
        }
      });
    });

    describe("recalcul à la modification du brouillon (Pitfall 13)", () => {
      it("lineVatRates sur une ligne BUDGET d'un brouillon à reprise : accepté, reprises recalculées, puis restaurées", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", { projectId, budgetLines: true, depositRefs: [deposit.ref] });
        const budgetLine = draft.lines.find((l) => l.sourceType === "BUDGET")!;
        expect(pricesOf(draft)).toEqual(["800.00"]);

        const lowered = await service.updateDraft(orgId, draft.id, { lineVatRates: [{ lineId: budgetLine.id, vatRate: 0.1 }] });
        expect(lowered.lines.find((l) => l.id === budgetLine.id)?.vatRate).toBe("0.1");
        expect(reprisesOf(lowered)).toHaveLength(0);

        const restored = await service.updateDraft(orgId, draft.id, { lineVatRates: [{ lineId: budgetLine.id, vatRate: 0.2 }] });
        expect(pricesOf(restored)).toEqual(["800.00"]);
      });

      it("lineVatRates sur une ligne de reprise : 400, rien de modifié", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", { projectId, budgetLines: true, depositRefs: [deposit.ref] });
        const reprise = reprisesOf(draft)[0];

        await expect(
          service.updateDraft(orgId, draft.id, { lineVatRates: [{ lineId: reprise.id, vatRate: 0.1 }] }),
        ).rejects.toBeInstanceOf(BadRequestException);

        const stored = await basePrisma.invoiceLine.findUniqueOrThrow({ where: { id: reprise.id } });
        expect(stored.vatRate.toString()).toBe("0.2");
      });

      it("updateDraft sans toucher aux lignes : les reprises restent telles quelles", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", { projectId, budgetLines: true, depositRefs: [deposit.ref] });

        const updated = await service.updateDraft(orgId, draft.id, { dueDate: "2027-01-01T00:00:00.000Z" });

        expect(updated.lines.map((l) => l.id).sort()).toEqual(draft.lines.map((l) => l.id).sort());
      });
    });

    describe("updateDraft depositRefs (CR-01, option 1)", () => {
      const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
      const selectionOf = async (invoiceId: string): Promise<unknown> =>
        (await basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).depositSelection;
      const linkedCount = (invoiceId: string): Promise<number> =>
        basePrisma.invoiceLine.count({ where: { invoiceId, depositInvoiceId: { not: null } } });
      const balanceDraft = (orgId: string, projectId: string) =>
        service.createDraft(orgId, "user", { projectId, budgetLines: true });

      it("brouillon sans reprise et acompte émis du projet : une ligne DEPOSIT liée, sélection enregistrée", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await balanceDraft(orgId, projectId);
        expect(reprisesOf(draft)).toHaveLength(0);

        const updated = await service.updateDraft(orgId, draft.id, { depositRefs: [deposit.ref] });

        expect(pricesOf(updated)).toEqual(["800.00"]);
        expect(await selectionOf(draft.id)).toEqual([deposit.ref]);
        expect(await linkedCount(draft.id)).toBe(1);
      });

      it("même PATCH renvoyé deux fois : aucune erreur, mêmes lignes de reprise", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await balanceDraft(orgId, projectId);

        const first = await service.updateDraft(orgId, draft.id, { depositRefs: [deposit.ref] });
        const second = await service.updateDraft(orgId, draft.id, { depositRefs: [deposit.ref] });

        expect(pricesOf(second)).toEqual(pricesOf(first));
        expect(reprisesOf(second).map((l) => l.description)).toEqual(reprisesOf(first).map((l) => l.description));
        expect(await selectionOf(draft.id)).toEqual([deposit.ref]);
      });

      it("acompte déjà repris en totalité par un autre brouillon : 409 DEPOSIT_UNAVAILABLE, lignes et sélection inchangées", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        await service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("5000.00")], depositRefs: [deposit.ref] });
        const other = await service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("1000.00")] });
        const linesOf = (): Promise<unknown[]> =>
          basePrisma.invoiceLine.findMany({ where: { invoiceId: other.id }, orderBy: { position: "asc" } });
        const before = await linesOf();

        const body = await unavailableCode(service.updateDraft(orgId, other.id, { depositRefs: [deposit.ref] }));

        expect(body).toMatchObject({ code: "DEPOSIT_UNAVAILABLE" });
        expect(await linesOf()).toEqual(before);
        expect(await selectionOf(other.id)).toBeNull();
      });

      it("références inconnue, d'un autre projet ou d'une autre org : 409 DEPOSIT_UNAVAILABLE, sans oracle d'existence", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const otherProjectId = await seedPhase7ProjectIn(orgId);
        const otherProject = await seedIssuedDeposit(orgId, otherProjectId);
        const foreign = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const otherOrg = await seedIssuedDeposit(foreign.orgId, foreign.projectId);
        const draft = await balanceDraft(orgId, projectId);

        for (const ref of [otherOrg.ref, otherProject.ref, { kind: "INVOICE" as const, id: UNKNOWN_ID }]) {
          const body = await unavailableCode(service.updateDraft(orgId, draft.id, { depositRefs: [ref] }));
          expect(body).toMatchObject({ code: "DEPOSIT_UNAVAILABLE" });
        }

        expect(await selectionOf(draft.id)).toBeNull();
        expect(await linkedCount(draft.id)).toBe(0);
      });

      it("acompte avoiré : 409 DEPOSIT_UNAVAILABLE", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        await creditNoteService.createCreditNote(orgId, deposit.ref.id);
        const draft = await balanceDraft(orgId, projectId);

        const body = await unavailableCode(service.updateDraft(orgId, draft.id, { depositRefs: [deposit.ref] }));

        expect(body).toMatchObject({ code: "DEPOSIT_UNAVAILABLE" });
      });

      it("une référence valide parmi des refusées : tout est refusé, rien n'est écrit", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const valid = await seedIssuedDeposit(orgId, projectId);
        const draft = await balanceDraft(orgId, projectId);

        const body = await unavailableCode(
          service.updateDraft(orgId, draft.id, { depositRefs: [valid.ref, { kind: "INVOICE", id: UNKNOWN_ID }] }),
        );

        expect(body).toMatchObject({ code: "DEPOSIT_UNAVAILABLE" });
        expect(await selectionOf(draft.id)).toBeNull();
        expect(await linkedCount(draft.id)).toBe(0);
      });

      it("depositRefs [] sur un brouillon à reprises : plus aucune ligne liée, sélection vide", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("1000.00")], depositRefs: [deposit.ref] });
        expect(reprisesOf(draft)).toHaveLength(1);

        const updated = await service.updateDraft(orgId, draft.id, { depositRefs: [] });

        expect(reprisesOf(updated)).toHaveLength(0);
        expect(await selectionOf(draft.id)).toEqual([]);
        expect(await linkedCount(draft.id)).toBe(0);
        // L'acompte est de nouveau proposable à un autre brouillon.
        const again = await service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("5000.00")], depositRefs: [deposit.ref] });
        expect(pricesOf(again)).toEqual(["800.00"]);
      });

      it("forme invalide (kind inconnu, null) : 400, brouillon intact", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const draft = await balanceDraft(orgId, projectId);

        await expect(
          service.updateDraft(orgId, draft.id, { depositRefs: [{ kind: "OTHER", id: "x" } as never] }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.updateDraft(orgId, draft.id, { depositRefs: "INVOICE" as never })).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(await selectionOf(draft.id)).toBeNull();
      });

      it("brouillon sans projet avec une référence : 400 ; liste vide acceptée", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", { freeLines: [freeLine("10.00")] });

        await expect(service.updateDraft(orgId, draft.id, { depositRefs: [deposit.ref] })).rejects.toBeInstanceOf(
          BadRequestException,
        );
        const emptied = await service.updateDraft(orgId, draft.id, { depositRefs: [] });
        expect(reprisesOf(emptied)).toHaveLength(0);
      });

      it("facture émise : 403, sélection inchangée", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("10.00")] });
        await forOrg(orgId).invoice.update({ where: { id: draft.id }, data: { status: "ISSUED" } as never });

        await expect(service.updateDraft(orgId, draft.id, { depositRefs: [deposit.ref] })).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        expect(await selectionOf(draft.id)).toBeNull();
      });

      it("PATCH de lignes libres seules sur un brouillon à reprises : reprises régénérées comme avant", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId);
        const draft = await service.createDraft(orgId, "user", {
          projectId,
          freeLines: [freeLine("500.00")],
          depositRefs: [deposit.ref],
        });
        expect(pricesOf(draft)).toEqual(["500.00"]);

        const updated = await service.updateDraft(orgId, draft.id, { freeLines: [freeLine("900.00")] });

        expect(pricesOf(updated)).toEqual(["800.00"]);
        expect(await selectionOf(draft.id)).toEqual([deposit.ref]);
      });

      it("PATCH depositRefs en parallèle de deux brouillons sur un acompte de 1000, bases 800 et 800 : 800 puis 200", async () => {
        const { orgId, projectId } = await seedPhase7Project({ snapshotLines: BUDGET_1000 });
        const deposit = await seedIssuedDeposit(orgId, projectId, [{ ht: "1000.00", rate: "0.2" }]);
        const a = await service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("800.00")] });
        const b = await service.createDraft(orgId, "user", { projectId, freeLines: [freeLine("800.00")] });

        const results = await Promise.all([
          service.updateDraft(orgId, a.id, { depositRefs: [deposit.ref] }),
          service.updateDraft(orgId, b.id, { depositRefs: [deposit.ref] }),
        ]);

        expect(results.flatMap(pricesOf).sort()).toEqual(["200.00", "800.00"]);
        const stored = await basePrisma.invoiceLine.findMany({ where: { depositInvoiceId: deposit.ref.id } });
        const total = stored.reduce((sum, l) => sum.plus(l.unitPrice.toString()), new Decimal(0));
        expect(total.toFixed(2)).toBe("1000.00");
      });
    });
  });

  describe("concurrence POOL : 2 factures parallèles sur le même pool (real Postgres)", () => {
    it("les deux réussissent, lots DISJOINTS, union == pool, aucun double-billing", async () => {
      // Pool de 4 entrées APPROVED billable libres.
      const pool = [
        await seedEntry(ORG_A, projectAId, { minutes: 60 }),
        await seedEntry(ORG_A, projectAId, { minutes: 60 }),
        await seedEntry(ORG_A, projectAId, { minutes: 60 }),
        await seedEntry(ORG_A, projectAId, { minutes: 60 }),
      ];

      // Deux créations parallèles réclamant TOUTES les 4 mêmes entrées (chevauchement total).
      const [inv1, inv2] = await Promise.all([
        service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [...pool] }),
        service.createDraft(ORG_A, "user-A", { projectId: projectAId, timeEntryIds: [...pool] }),
      ]);

      // Les deux factures réussissent (aucune n'a levé) et sont des DRAFT distincts.
      expect(inv1.status).toBe("DRAFT");
      expect(inv2.status).toBe("DRAFT");
      expect(inv1.id).not.toBe(inv2.id);

      const lot1 = inv1.lines.filter((l) => l.sourceType === "TIME").map((l) => l.timeEntryId as string);
      const lot2 = inv2.lines.filter((l) => l.sourceType === "TIME").map((l) => l.timeEntryId as string);

      // DISJOINTS : aucune entrée n'apparaît sur les deux factures (pas de double-billing).
      const intersection = lot1.filter((id) => lot2.includes(id));
      expect(intersection).toEqual([]);

      // UNION == pool : chaque entrée réclamable a exactement un propriétaire.
      expect([...lot1, ...lot2].sort()).toEqual([...pool].sort());

      // Preuve DB : chaque entrée pointe vers exactement une des deux factures, cohérente avec son lot.
      for (const id of pool) {
        const entry = (await forOrg(ORG_A).timeEntry.findFirst({ where: { id } })) as {
          invoiceId: string | null;
        };
        expect([inv1.id, inv2.id]).toContain(entry.invoiceId);
        const owner = entry.invoiceId === inv1.id ? lot1 : lot2;
        expect(owner).toContain(id);
      }
    });
  });

  // === Phase 3 (v1.3) : brouillon d'acompte verrouillé (D-06, T-3-13) ===
  describe("brouillon de facture d'acompte : verrou serveur (D-06)", () => {
    let depSeq = 0;

    async function seedDepositDraft(orgId: string, projectId: string, snapshotExtra: object = {}): Promise<string> {
      const payment = await basePrisma.payment.create({
        data: {
          orgId,
          projectId,
          stripePaymentIntentId: `pi_d06_${++depSeq}`,
          kind: "DEPOSIT",
          status: "PAID",
          amountCents: 12000,
        },
      });
      const inv = await basePrisma.invoice.create({
        data: {
          orgId,
          projectId,
          docType: "INVOICE",
          series: "FA",
          status: "DRAFT",
          dueDate: new Date("2026-06-30T00:00:00Z"),
          depositPaymentId: payment.id,
          depositSnapshot: {
            collectedAt: "2026-03-15T10:00:00.000Z",
            collectedCents: 12000,
            gapCents: 0,
            ...snapshotExtra,
          },
          lines: {
            create: [
              { sourceType: "DEPOSIT", description: "Acompte", quantity: "1", unitPrice: "100.00", vatRate: "0.2", position: 0 },
            ],
          },
        } as never,
      });
      return inv.id;
    }

    async function lockedCode(promise: Promise<unknown>): Promise<unknown> {
      const err = await promise.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      return (err as ForbiddenException).getResponse();
    }

    it("PATCH clientOrgId seul : accepté", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId);
      const client = (await forOrg(orgId).clientOrg.create({
        data: { name: "Client rattaché", country: "FR" } as never,
      })) as { id: string };

      const dto = await service.updateDraft(orgId, depositId, { clientOrgId: client.id });

      expect(dto.clientOrgId).toBe(client.id);
      expect(dto.lines).toHaveLength(1);
    });

    it("freeLines, lineVatRates, dueDate, operationCategory, deliveryAddress : 403 DEPOSIT_DRAFT_LOCKED, aucune écriture", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId);
      const before = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });
      const lineId = before.lines[0].id;

      const patches = [
        { freeLines: [{ sourceType: "FREE" as const, description: "Autre", quantity: "1", unitPrice: "999.00", vatRate: 0.2, position: 0 }] },
        { lineVatRates: [{ lineId, vatRate: 0.1 }] },
        { dueDate: "2027-01-01T00:00:00.000Z" },
        { operationCategory: "GOODS" as const },
        { deliveryAddress: { street: "1 rue X", postalCode: "75001", city: "Paris", country: "FR" } },
        // Combiné au client : tout refus est atomique.
        { clientOrgId: null, dueDate: "2027-01-01T00:00:00.000Z" },
      ];
      for (const patch of patches) {
        const body = await lockedCode(service.updateDraft(orgId, depositId, patch));
        expect(body).toMatchObject({ code: "DEPOSIT_DRAFT_LOCKED" });
      }

      const after = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });
      expect(after.updatedAt).toEqual(before.updatedAt);
      expect(after.dueDate).toEqual(before.dueDate);
      expect(after.operationCategory).toEqual(before.operationCategory);
      expect(after.lines).toEqual(before.lines);
    });

    it("depositRefs : 403 DEPOSIT_DRAFT_LOCKED, ni sélection ni ligne écrites (T-3-52)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId);
      const before = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });

      for (const depositRefs of [[], [{ kind: "INVOICE" as const, id: depositId }]]) {
        const body = await lockedCode(service.updateDraft(orgId, depositId, { depositRefs }));
        expect(body).toMatchObject({ code: "DEPOSIT_DRAFT_LOCKED" });
      }

      const after = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });
      expect(after.depositSelection).toEqual(before.depositSelection);
      expect(after.lines).toEqual(before.lines);
      expect(after.updatedAt).toEqual(before.updatedAt);
    });

    // --- G-03-10 : seule exception au verrou D-06, le taux d'un brouillon d'acompte de repli ---

    async function depositLineOf(depositId: string): Promise<string> {
      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });
      return row.lines[0].id;
    }

    it("repli : lineVatRates 0.1 remplace la ligne par le HT de l'encaissé à 10 %, libellé, écart et rateFallback conservés", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const lineId = await depositLineOf(depositId);

      const dto = await service.updateDraft(orgId, depositId, { lineVatRates: [{ lineId, vatRate: 0.1 }] });

      expect(dto.lines).toHaveLength(1);
      expect(dto.lines[0]).toMatchObject({
        sourceType: "DEPOSIT",
        description: "Acompte sur Projet P7 (TVA 10 %)",
        unitPrice: "109.09",
        vatRate: "0.1",
      });
      expect(dto.depositSnapshot).toMatchObject({ collectedCents: 12000, gapCents: 0, rateFallback: true });
      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });
      expect(row.status).toBe("DRAFT");
      expect(row.lines).toHaveLength(1);
      expect(row.depositSnapshot).toMatchObject({ collectedCents: 12000, gapCents: 0, rateFallback: true });
    });

    it("repli : la correction date le snapshot (rateCorrectedAt), garde rateFallback, et une seconde correction l'avance (03 IN-07)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const lineId = await depositLineOf(depositId);
      // Seule l'horloge Date est figée : les minuteries de pg et de Testcontainers restent réelles.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-11-20T10:00:00.000Z"));
        const first = await service.updateDraft(orgId, depositId, { lineVatRates: [{ lineId, vatRate: 0.1 }] });
        expect(first.depositSnapshot).toMatchObject({
          rateFallback: true,
          gapCents: 0,
          rateCorrectedAt: "2026-11-20T10:00:00.000Z",
        });
        const stored = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId } });
        expect(stored.depositSnapshot).toMatchObject({ rateFallback: true, rateCorrectedAt: "2026-11-20T10:00:00.000Z" });

        vi.setSystemTime(new Date("2026-11-21T08:30:00.000Z"));
        const secondLineId = await depositLineOf(depositId);
        const second = await service.updateDraft(orgId, depositId, {
          lineVatRates: [{ lineId: secondLineId, vatRate: 0.055 }],
        });
        expect(second.lines[0].vatRate).toBe("0.055");
        expect(second.depositSnapshot).toMatchObject({
          rateFallback: true,
          rateCorrectedAt: "2026-11-21T08:30:00.000Z",
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("repli : lineVatRates 0.055 donne le HT dont le TTC est le plus proche de l'encaissé (|écart| <= 1)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const lineId = await depositLineOf(depositId);

      const dto = await service.updateDraft(orgId, depositId, { lineVatRates: [{ lineId, vatRate: 0.055 }] });

      expect(dto.lines).toHaveLength(1);
      expect(dto.lines[0].description).toBe("Acompte sur Projet P7 (TVA 5,5 %)");
      expect(dto.lines[0].vatRate).toBe("0.055");
      const gap = (dto.depositSnapshot as { gapCents: number }).gapCents;
      expect(Math.abs(gap)).toBeLessThanOrEqual(1);
      const ht = new Decimal(dto.lines[0].unitPrice);
      const ttcCents = ht.mul(1.055).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).mul(100);
      expect(Math.abs(ttcCents.toNumber() - 12000)).toBeLessThanOrEqual(1);
    });

    it("repli : le montant vient du snapshot en base, jamais de la requête (collectedCents inchangé)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const lineId = await depositLineOf(depositId);

      // Champ inconnu glissé dans l'entrée : ignoré, le TTC reste celui de l'encaissé.
      await service.updateDraft(orgId, depositId, {
        lineVatRates: [{ lineId, vatRate: 0.1, amountCents: 999999 } as never],
      });

      const row = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });
      expect(row.depositSnapshot).toMatchObject({ collectedCents: 12000 });
      expect(row.lines[0].unitPrice.toString()).toBe("109.09");
    });

    it("brouillon d'acompte sans rateFallback : lineVatRates reste verrouillé (403 DEPOSIT_DRAFT_LOCKED)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId);
      const lineId = await depositLineOf(depositId);

      const body = await lockedCode(service.updateDraft(orgId, depositId, { lineVatRates: [{ lineId, vatRate: 0.1 }] }));

      expect(body).toMatchObject({ code: "DEPOSIT_DRAFT_LOCKED" });
    });

    it("repli : freeLines, dueDate, operationCategory, depositRefs restent verrouillés, même combinés à lineVatRates", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const lineId = await depositLineOf(depositId);
      const before = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });

      const patches = [
        { freeLines: [{ sourceType: "FREE" as const, description: "Autre", quantity: "1", unitPrice: "9.00", vatRate: 0.2, position: 0 }] },
        { dueDate: "2027-01-01T00:00:00.000Z" },
        { operationCategory: "GOODS" as const },
        { depositRefs: [] },
        { lineVatRates: [{ lineId, vatRate: 0.1 }], dueDate: "2027-01-01T00:00:00.000Z" },
      ];
      for (const patch of patches) {
        const body = await lockedCode(service.updateDraft(orgId, depositId, patch));
        expect(body).toMatchObject({ code: "DEPOSIT_DRAFT_LOCKED" });
      }

      const after = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });
      expect(after.lines).toEqual(before.lines);
      expect(after.depositSnapshot).toEqual(before.depositSnapshot);
      expect(after.updatedAt).toEqual(before.updatedAt);
    });

    it("repli : deux entrées, ou une ligne étrangère au brouillon : 400 « Taux de l'acompte invalide. », rien d'écrit", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const otherId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const lineId = await depositLineOf(depositId);
      const foreignLineId = await depositLineOf(otherId);
      const before = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });

      const bad = [
        [
          { lineId, vatRate: 0.1 },
          { lineId, vatRate: 0.055 },
        ],
        [{ lineId: foreignLineId, vatRate: 0.1 }],
        [{ lineId: "00000000-0000-4000-8000-000000000000", vatRate: 0.1 }],
      ];
      for (const lineVatRates of bad) {
        const err = await service.updateDraft(orgId, depositId, { lineVatRates }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).message).toBe("Taux de l'acompte invalide.");
      }

      const after = await basePrisma.invoice.findUniqueOrThrow({ where: { id: depositId }, include: { lines: true } });
      expect(after.lines).toEqual(before.lines);
      expect(after.depositSnapshot).toEqual(before.depositSnapshot);
    });

    it("repli : un taux hors des taux de TVA autorisés est refusé (400), rien d'écrit", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const lineId = await depositLineOf(depositId);

      const err = await service.updateDraft(orgId, depositId, { lineVatRates: [{ lineId, vatRate: 0.33 }] }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).message).toBe("Taux de l'acompte invalide.");
    });

    it("repli en régime FRANCHISE : lineVatRates refusé (400), comme pour toute facture hors régime normal", async () => {
      const { orgId, projectId } = await seedPhase7Project({ regime: "FRANCHISE" });
      const depositId = await seedDepositDraft(orgId, projectId, { rateFallback: true });
      const lineId = await depositLineOf(depositId);

      const err = await service.updateDraft(orgId, depositId, { lineVatRates: [{ lineId, vatRate: 0.1 }] }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(BadRequestException);
    });

    it("deleteDraft : 403 DEPOSIT_DRAFT_LOCKED, brouillon intact", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const depositId = await seedDepositDraft(orgId, projectId);

      const body = await lockedCode(service.deleteDraft(orgId, depositId));

      expect(body).toMatchObject({ code: "DEPOSIT_DRAFT_LOCKED" });
      const still = await basePrisma.invoice.findUnique({ where: { id: depositId }, include: { lines: true } });
      expect(still?.status).toBe("DRAFT");
      expect(still?.lines).toHaveLength(1);
    });

    it("un brouillon ordinaire garde son comportement (édition et suppression)", async () => {
      const { orgId, projectId } = await seedPhase7Project({});
      const draft = await service.createDraft(orgId, "user", {
        projectId,
        freeLines: [{ sourceType: "FREE", description: "Prestation", quantity: "1", unitPrice: "10.00", vatRate: 0.2, position: 0 }],
      });

      const patched = await service.updateDraft(orgId, draft.id, { dueDate: "2027-01-01T00:00:00.000Z" });
      expect(patched.dueDate).toBe("2027-01-01T00:00:00.000Z");

      await service.deleteDraft(orgId, draft.id);
      expect(await basePrisma.invoice.findUnique({ where: { id: draft.id } })).toBeNull();
    });

    it("brouillon d'acompte d'une autre org : 404 avant tout refus de verrou", async () => {
      const a = await seedPhase7Project({});
      const b = await seedPhase7Project({});
      const depositId = await seedDepositDraft(a.orgId, a.projectId);

      await expect(service.updateDraft(b.orgId, depositId, { dueDate: null })).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.deleteDraft(b.orgId, depositId)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
