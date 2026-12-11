import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InvoiceDto } from "@nolvi/shared";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../tests/setup/migrations";
import type { CreditNoteIssuedHook } from "./credit-note-issued-hook";

// Couture CREDIT_NOTE_ISSUED_HOOK (Phase 2, C7) sur Postgres RÉEL, aucun mock de base. Prouve : le crochet reçoit
// la transaction de l'avoir (avoir déjà ISSUED avec son numéro AV) ; un crochet isolé par SAVEPOINT ne peut pas
// faire échouer l'avoir (spike A3, RFD-05) ; sans SAVEPOINT une instruction SQL en échec emporte l'avoir ; un crochet
// qui lève annule l'avoir ; sans crochet le comportement est celui d'avant.

type BasePrisma = typeof import("@nolvi/db").basePrisma;
type CloseDb = typeof import("@nolvi/db").closeDb;
type InvoicingServiceCtor = typeof import("./invoicing.service").InvoicingService;
type InvoiceIssueServiceCtor = typeof import("./invoice-issue.service").InvoiceIssueService;
type CreditNoteServiceCtor = typeof import("./credit-note.service").CreditNoteService;

const FREE_LINES = [
  { sourceType: "FREE" as const, description: "Prestation", quantity: "1", unitPrice: "50.00", vatRate: 0.2, position: 0 },
];

describe("CREDIT_NOTE_ISSUED_HOOK : appelé dans la transaction de l'avoir (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let invoicing: InstanceType<InvoicingServiceCtor>;
  let IssueService: InvoiceIssueServiceCtor;
  let CreditService: CreditNoteServiceCtor;

  let orgSeq = 0;

  async function seedOrg(): Promise<{ orgId: string; clientOrgId: string }> {
    const orgId = `org-cnhook-${++orgSeq}`;
    await basePrisma.organization.create({
      data: {
        id: orgId,
        name: "Org hook avoir",
        slug: orgId,
        vatRegime: "NORMAL",
        vatNumber: "FR12345678901",
        country: "FR",
        siret: "55210055400005",
        legalStreet: "1 rue de la Paix",
        legalPostalCode: "75002",
        legalCity: "Paris",
      } as never,
    });
    const client = await basePrisma.clientOrg.create({
      data: {
        orgId,
        name: "ACME SARL",
        siren: "552100554",
        country: "FR",
        street: "10 avenue des Champs",
        postalCode: "69001",
        city: "Lyon",
      },
    });
    return { orgId, clientOrgId: client.id };
  }

  async function seedIssued(orgId: string, clientOrgId: string): Promise<InvoiceDto> {
    const draft = await invoicing.createDraft(orgId, "user", { freeLines: FREE_LINES, clientOrgId });
    return new IssueService().issueInvoice(orgId, draft.id);
  }

  const creditNotesOf = (orgId: string, originalId: string) =>
    basePrisma.invoice.findMany({ where: { orgId, correctedInvoiceId: originalId } });

  beforeAll(async () => {
    pg = await startPostgres();
    applyMigrations(pg.uri);
    process.env.DATABASE_URL = pg.uri;
    ({ basePrisma, closeDb } = await import("@nolvi/db"));
    const { InvoicingService } = await import("./invoicing.service");
    ({ InvoiceIssueService: IssueService } = await import("./invoice-issue.service"));
    ({ CreditNoteService: CreditService } = await import("./credit-note.service"));
    invoicing = new InvoicingService();
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("(a) le crochet reçoit la transaction de l'avoir déjà ISSUED avec son numéro AV et le DTO de l'avoir", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const original = await seedIssued(orgId, clientOrgId);
    const calls: InvoiceDto[] = [];
    const hook: CreditNoteIssuedHook = {
      async onIssued(tx, dto) {
        const seen = await tx.invoice.findFirstOrThrow({ where: { id: dto.id, orgId } });
        expect(seen.status).toBe("ISSUED");
        expect(seen.invoiceNumber).toMatch(/^AV-/);
        calls.push(dto);
      },
    };

    const creditNote = await new CreditService(undefined, hook).createCreditNote(orgId, original.id);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(creditNote);
    expect(calls[0].docType).toBe("CREDIT_NOTE");
    expect(calls[0].correctedInvoiceId).toBe(original.id);
  });

  it("(b) spike A3 : SAVEPOINT + instruction en échec + ROLLBACK TO SAVEPOINT laisse l'avoir ISSUED avec son numéro AV", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const original = await seedIssued(orgId, clientOrgId);
    let sawFailure = false;
    const hook: CreditNoteIssuedHook = {
      async onIssued(tx) {
        await tx.$executeRaw`SAVEPOINT refund_intent`;
        try {
          await tx.$queryRaw`SELECT 1 / 0`;
        } catch {
          sawFailure = true;
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT refund_intent`;
        }
      },
    };

    const creditNote = await new CreditService(undefined, hook).createCreditNote(orgId, original.id);

    expect(sawFailure).toBe(true);
    // Lecture faite APRÈS la transaction : l'avoir est bien commité.
    const rows = await creditNotesOf(orgId, original.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(creditNote.id);
    expect(rows[0].status).toBe("ISSUED");
    expect(rows[0].invoiceNumber).toMatch(/^AV-/);
    // Le second avoir sur la même facture reste refusé (chemin 409 inchangé).
    await expect(new CreditService().createCreditNote(orgId, original.id)).rejects.toMatchObject({ status: 409 });
  });

  it("(c) contre-preuve C7b : la même instruction en échec SANS SAVEPOINT emporte l'avoir", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const original = await seedIssued(orgId, clientOrgId);
    const hook: CreditNoteIssuedHook = {
      async onIssued(tx) {
        try {
          await tx.$queryRaw`SELECT 1 / 0`;
        } catch {
          // Erreur JS attrapée, mais la transaction Postgres est déjà avortée.
        }
      },
    };

    // Constat réel : Postgres transforme le COMMIT d'une transaction avortée en ROLLBACK sans erreur, donc Prisma
    // peut RÉSOUDRE alors que l'avoir n'existe pas. Seule la lecture après coup fait foi, jamais la résolution.
    await new CreditService(undefined, hook).createCreditNote(orgId, original.id).catch(() => undefined);

    expect(await creditNotesOf(orgId, original.id)).toHaveLength(0);
    const counter = await basePrisma.invoiceCounter.findFirst({ where: { orgId, series: "AV" } });
    expect(counter?.last ?? 0).toBe(0);
  });

  it("(d) un crochet qui lève annule l'avoir : aucune facture AV créée, numéro AV non consommé", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const original = await seedIssued(orgId, clientOrgId);
    const hook: CreditNoteIssuedHook = {
      async onIssued() {
        throw new Error("intention indisponible");
      },
    };

    await expect(new CreditService(undefined, hook).createCreditNote(orgId, original.id)).rejects.toThrow(
      "intention indisponible",
    );

    expect(await creditNotesOf(orgId, original.id)).toHaveLength(0);
    const counter = await basePrisma.invoiceCounter.findFirst({ where: { orgId, series: "AV" } });
    expect(counter?.last ?? 0).toBe(0);
  });

  it("(e) sans crochet : l'avoir se comporte comme avant", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const original = await seedIssued(orgId, clientOrgId);

    const creditNote = await new CreditService().createCreditNote(orgId, original.id);

    expect(creditNote.docType).toBe("CREDIT_NOTE");
    expect(creditNote.status).toBe("ISSUED");
  });
});
