import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import Decimal from "decimal.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { startPostgres } from "../../../tests/setup/testcontainers";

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

const here = dirname(fileURLToPath(import.meta.url)); // packages/invoicing/src
const dbPackageDir = resolve(here, "../../shared/db"); // packages/shared/db

const ORG_A = "org-invoicing-A";
const ORG_B = "org-invoicing-B";

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type InvoicingServiceCtor = typeof import("./invoicing.service").InvoicingService;

describe("InvoicingService: createDraft mixte + claim atomique POOL + immuabilité (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let service: InstanceType<InvoicingServiceCtor>;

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

    const require = createRequire(import.meta.url);
    const prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    const schemaPath = resolve(dbPackageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: dbPackageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg, basePrisma, closeDb } = await import("@kessel/db"));
    const { InvoicingService } = await import("./invoicing.service");
    service = new InvoicingService();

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

      const inv = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id1, id2] });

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
      const inv = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id] });
      const line = inv.lines.find((l) => l.timeEntryId === id);
      expect(line?.description).toBe("Project A - 01/07/2026");
    });

    it("time sans description avec tache : libelle 'Projet - Tache - JJ/MM/AAAA'", async () => {
      const task = await basePrisma.task.create({
        data: { projectId: projectAId, title: "Design", position: 0 },
      });
      const id = await seedEntry(ORG_A, projectAId, { description: null, taskId: task.id });
      const inv = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id] });
      const line = inv.lines.find((l) => l.timeEntryId === id);
      expect(line?.description).toBe("Project A - Design - 01/07/2026");
    });

    it("time avec description : libelle conserve verbatim", async () => {
      const id = await seedEntry(ORG_A, projectAId, { description: "Atelier" });
      const inv = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id] });
      expect(inv.lines.find((l) => l.timeEntryId === id)?.description).toBe("Atelier");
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
      const inv1 = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id] });
      expect(inv1.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(1);

      // Deuxième facture réclame le MÊME id (déjà pris) : aucune exception, 0 ligne TIME.
      const inv2 = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id] });
      expect(inv2.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(0);
    });

    it("non-facturable/non-approuvée : une entrée DRAFT ou non-billable n'est jamais réclamée", async () => {
      const draftEntry = await seedEntry(ORG_A, projectAId, { status: "DRAFT" });
      const nonBillable = await seedEntry(ORG_A, projectAId, { billable: false });

      const inv = await service.createDraft(ORG_A, "user-A", {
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
      const inv = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id] });
      expect(inv.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(1);

      await service.deleteDraft(ORG_A, inv.id);

      // La facture n'existe plus, et l'entrée est déverrouillée.
      const gone = await forOrg(ORG_A).invoice.findFirst({ where: { id: inv.id } });
      expect(gone).toBeNull();
      const entry = await forOrg(ORG_A).timeEntry.findFirst({ where: { id } });
      expect((entry as { invoicedAt: Date | null }).invoicedAt).toBeNull();
      expect((entry as { invoiceId: string | null }).invoiceId).toBeNull();

      // Preuve de re-sélectionnabilité : une nouvelle facture peut la réclamer à nouveau.
      const inv2 = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id] });
      expect(inv2.lines.filter((l) => l.sourceType === "TIME")).toHaveLength(1);
    });

    it("WR-06 : quantité TIME à 4 décimales (1 min -> 0.0167, 7 -> 0.1167, 90 -> 1.5)", async () => {
      const ids = [
        await seedEntry(ORG_A, projectAId, { minutes: 1 }),
        await seedEntry(ORG_A, projectAId, { minutes: 7 }),
        await seedEntry(ORG_A, projectAId, { minutes: 90 }),
      ];
      const inv = await service.createDraft(ORG_A, "user-A", { timeEntryIds: ids });
      const byEntry = new Map(inv.lines.map((l) => [l.timeEntryId, l]));
      expect(byEntry.get(ids[0])?.quantity).toBe("0.0167");
      expect(byEntry.get(ids[1])?.quantity).toBe("0.1167");
      expect(byEntry.get(ids[2])?.quantity).toBe("1.5");
      // 1 min à 100 EUR/h : 1.67 EUR (avant : 2.00).
      const l0 = byEntry.get(ids[0])!;
      expect(new Decimal(l0.quantity).mul(l0.unitPrice).toDecimalPlaces(2).toString()).toBe("1.67");
    });

    it("immuabilité (INV-05) : updateDraft et deleteDraft d'une facture ISSUED -> 403", async () => {
      const inv = await service.createDraft(ORG_A, "user-A", { budgetLines: true, projectId: projectAId });
      // Simuler l'émission (Plan 04) : flip DRAFT -> ISSUED.
      await forOrg(ORG_A).invoice.update({ where: { id: inv.id }, data: { status: "ISSUED" } as never });

      await expect(service.updateDraft(ORG_A, inv.id, { dueDate: "2026-09-01" })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.deleteDraft(ORG_A, inv.id)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("CR-03 : deleteDraft concurrent d'une émission ne supprime jamais la facture ISSUED (verrous intacts)", async () => {
      const id = await seedEntry(ORG_A, projectAId, { minutes: 60 });
      const inv = await service.createDraft(ORG_A, "user-A", { timeEntryIds: [id] });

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
        service.createDraft(ORG_A, "user-A", { timeEntryIds: [...pool] }),
        service.createDraft(ORG_A, "user-A", { timeEntryIds: [...pool] }),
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
});
