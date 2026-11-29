import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InvoiceDto } from "@kessel/shared";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../tests/setup/migrations";
import type { InvoiceIssuedHook } from "./invoice-issued-hook";

// Couture d'émission INVOICE_ISSUED_HOOK (D-07) sur Postgres RÉEL, aucun mock de base. Prouve : le crochet reçoit
// la transaction d'émission et le DTO émis ; une erreur du crochet annule l'émission (brouillon intact, numéro
// non consommé) ; l'avoir appelle le crochet ; sans crochet le comportement est celui d'avant.

type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type InvoicingServiceCtor = typeof import("./invoicing.service").InvoicingService;
type InvoiceIssueServiceCtor = typeof import("./invoice-issue.service").InvoiceIssueService;
type CreditNoteServiceCtor = typeof import("./credit-note.service").CreditNoteService;

const FREE_LINES = [
  { sourceType: "FREE" as const, description: "Prestation", quantity: "1", unitPrice: "50.00", vatRate: 0.2, position: 0 },
];

describe("INVOICE_ISSUED_HOOK : appelé dans la transaction d'émission (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let invoicing: InstanceType<InvoicingServiceCtor>;
  let IssueService: InvoiceIssueServiceCtor;
  let CreditService: CreditNoteServiceCtor;

  let orgSeq = 0;

  async function seedOrg(): Promise<{ orgId: string; clientOrgId: string }> {
    const orgId = `org-hook-${++orgSeq}`;
    await basePrisma.organization.create({
      data: {
        id: orgId,
        name: "Org hook",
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

  async function seedDraft(orgId: string, clientOrgId: string): Promise<string> {
    return (await invoicing.createDraft(orgId, "user", { freeLines: FREE_LINES, clientOrgId })).id;
  }

  const counterOf = async (orgId: string): Promise<number> =>
    (await basePrisma.invoiceCounter.findFirst({ where: { orgId, series: "FA" } }))?.last ?? 0;

  beforeAll(async () => {
    pg = await startPostgres();
    applyMigrations(pg.uri);
    process.env.DATABASE_URL = pg.uri;
    ({ basePrisma, closeDb } = await import("@kessel/db"));
    const { InvoicingService } = await import("./invoicing.service");
    ({ InvoiceIssueService: IssueService } = await import("./invoice-issue.service"));
    ({ CreditNoteService: CreditService } = await import("./credit-note.service"));
    invoicing = new InvoicingService();
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("l'émission appelle le crochet avec la même transaction et le DTO émis", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const calls: { tx: unknown; dto: InvoiceDto }[] = [];
    const hook: InvoiceIssuedHook = {
      async onIssued(tx, dto) {
        // La transaction est celle de l'émission : la facture y est déjà ISSUED mais pas encore commitée.
        const seen = await tx.invoice.findFirstOrThrow({ where: { id: dto.id, orgId } });
        expect(seen.status).toBe("ISSUED");
        calls.push({ tx, dto });
      },
    };
    const draftId = await seedDraft(orgId, clientOrgId);

    const issued = await new IssueService(hook).issueInvoice(orgId, draftId);

    expect(calls).toHaveLength(1);
    expect(calls[0].dto).toEqual(issued);
    expect(calls[0].dto.orgId).toBe(orgId);
    expect(calls[0].dto.invoiceNumber).toMatch(/^FA-/);
  });

  it("un crochet qui lève annule l'émission : brouillon intact, numéro nul, compteur inchangé", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const draftId = await seedDraft(orgId, clientOrgId);
    const before = await counterOf(orgId);
    const hook: InvoiceIssuedHook = {
      async onIssued() {
        throw new Error("outbox indisponible");
      },
    };

    await expect(new IssueService(hook).issueInvoice(orgId, draftId)).rejects.toThrow("outbox indisponible");

    const row = await basePrisma.invoice.findFirstOrThrow({ where: { id: draftId, orgId } });
    expect(row.status).toBe("DRAFT");
    expect(row.invoiceNumber).toBeNull();
    expect(await counterOf(orgId)).toBe(before);
  });

  it("createCreditNote appelle le crochet avec le DTO de l'avoir", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const original = await new IssueService().issueInvoice(orgId, await seedDraft(orgId, clientOrgId));
    const calls: InvoiceDto[] = [];
    const hook: InvoiceIssuedHook = {
      async onIssued(_tx, dto) {
        calls.push(dto);
      },
    };

    const creditNote = await new CreditService(hook).createCreditNote(orgId, original.id);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(creditNote);
    expect(calls[0].docType).toBe("CREDIT_NOTE");
    expect(calls[0].correctedInvoiceId).toBe(original.id);
  });

  it("un crochet qui lève annule l'avoir : aucune facture AV créée", async () => {
    const { orgId, clientOrgId } = await seedOrg();
    const original = await new IssueService().issueInvoice(orgId, await seedDraft(orgId, clientOrgId));
    const hook: InvoiceIssuedHook = {
      async onIssued() {
        throw new Error("outbox indisponible");
      },
    };

    await expect(new CreditService(hook).createCreditNote(orgId, original.id)).rejects.toThrow("outbox indisponible");

    expect(await basePrisma.invoice.count({ where: { orgId, correctedInvoiceId: original.id } })).toBe(0);
  });

  it("sans crochet : émission et avoir se comportent comme avant", async () => {
    const { orgId, clientOrgId } = await seedOrg();

    const issued = await new IssueService().issueInvoice(orgId, await seedDraft(orgId, clientOrgId));
    const creditNote = await new CreditService().createCreditNote(orgId, issued.id);

    expect(issued.status).toBe("ISSUED");
    expect(creditNote.docType).toBe("CREDIT_NOTE");
  });
});
