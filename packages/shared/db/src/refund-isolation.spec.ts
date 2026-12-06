import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../../tests/setup/migrations";

// Test d'ISOLATION CROSS-TENANT de Refund et RefundEvent (v1.4 Phase 2, RFD-01, D-13, T-02-07) — real Postgres, AUCUN mock.
// Org B ne lit, ne modifie et ne supprime jamais un remboursement ni un événement de remboursement d'Org A.

const ORG_A = "org-refund-iso-A";
const ORG_B = "org-refund-iso-B";

type ForOrg = typeof import("./tenant-client").forOrg;
type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("refund-isolation: Org B cannot reach Org A Refund / RefundEvent (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let originalAId: string;
  let creditNoteAId: string;
  let refundAId: string;
  let eventAId: string;

  // Une facture d'origine, un avoir (facture à part entière) et un Payment par org, créés avec le client brut du harnais.
  async function seedOrg(orgId: string): Promise<{ originalId: string; creditNoteId: string; paymentId: string }> {
    const original = await basePrisma.invoice.create({ data: { orgId } });
    const creditNote = await basePrisma.invoice.create({
      data: { orgId, docType: "CREDIT_NOTE", series: "AV", correctedInvoiceId: original.id },
    });
    const payment = await basePrisma.payment.create({
      data: { orgId, invoiceId: original.id, kind: "INVOICE", status: "PAID", amountCents: 12000, stripePaymentIntentId: `pi_${orgId}` },
    });
    return { originalId: original.id, creditNoteId: creditNote.id, paymentId: payment.id };
  }

  beforeAll(async () => {
    pg = await startPostgres();
    applyMigrations(pg.uri);

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg } = await import("./tenant-client"));
    ({ basePrisma, closeDb } = await import("./client"));

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-refund-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-refund-b" } });

    const a = await seedOrg(ORG_A);
    const b = await seedOrg(ORG_B);
    originalAId = a.originalId;
    creditNoteAId = a.creditNoteId;

    const refundA = await forOrg(ORG_A).refund.create({
      data: {
        creditNoteId: a.creditNoteId,
        invoiceId: a.originalId,
        paymentId: a.paymentId,
        status: "QUEUED",
        amountCents: 12000,
      } as never,
    });
    refundAId = (refundA as { id: string }).id;
    const refundB = await forOrg(ORG_B).refund.create({
      data: {
        creditNoteId: b.creditNoteId,
        invoiceId: b.originalId,
        paymentId: b.paymentId,
        status: "QUEUED",
        amountCents: 12000,
      } as never,
    });

    const eventA = await forOrg(ORG_A).refundEvent.create({
      data: { refundId: refundAId, kind: "CREATED", code: "QUEUED" } as never,
    });
    eventAId = (eventA as { id: string }).id;
    await forOrg(ORG_B).refundEvent.create({
      data: { refundId: (refundB as { id: string }).id, kind: "CREATED", code: "QUEUED" } as never,
    });
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("garde-fou anti faux-vert : Org A lit son propre remboursement et son événement", async () => {
    const refunds = await forOrg(ORG_A).refund.findMany();
    const events = await forOrg(ORG_A).refundEvent.findMany();
    expect(refunds.map((r: { id: string }) => r.id)).toEqual([refundAId]);
    expect(events.map((e: { id: string }) => e.id)).toEqual([eventAId]);
  });

  it("Org B ne lit aucun remboursement d'Org A (findMany, findFirst, findUnique par id, count)", async () => {
    const list = await forOrg(ORG_B).refund.findMany();
    expect(list.map((r: { id: string }) => r.id)).not.toContain(refundAId);
    expect(list).toHaveLength(1);
    expect(await forOrg(ORG_B).refund.findFirst({ where: { id: refundAId } })).toBeNull();
    expect(await forOrg(ORG_B).refund.findFirst({ where: { creditNoteId: creditNoteAId } })).toBeNull();
    expect(await forOrg(ORG_B).refund.findFirst({ where: { invoiceId: originalAId } })).toBeNull();
    expect(await forOrg(ORG_B).refund.findUnique({ where: { id: refundAId } })).toBeNull();
    expect(await forOrg(ORG_B).refund.count({ where: { id: refundAId } })).toBe(0);
  });

  it("Org B ne lit aucun événement de remboursement d'Org A (findMany, findFirst, findUnique par id, count)", async () => {
    const list = await forOrg(ORG_B).refundEvent.findMany();
    expect(list.map((e: { id: string }) => e.id)).not.toContain(eventAId);
    expect(list).toHaveLength(1);
    expect(await forOrg(ORG_B).refundEvent.findFirst({ where: { id: eventAId } })).toBeNull();
    expect(await forOrg(ORG_B).refundEvent.findUnique({ where: { id: eventAId } })).toBeNull();
    expect(await forOrg(ORG_B).refundEvent.count({ where: { refundId: refundAId } })).toBe(0);
  });

  it("Org B ne modifie ni ne supprime le remboursement d'Org A", async () => {
    const updated = await forOrg(ORG_B).refund.updateMany({ where: { id: refundAId }, data: { status: "FAILED" } });
    const deleted = await forOrg(ORG_B).refund.deleteMany({ where: { id: refundAId } });
    expect(updated.count).toBe(0);
    expect(deleted.count).toBe(0);

    const row = await basePrisma.refund.findUniqueOrThrow({ where: { id: refundAId } });
    expect(row.status).toBe("QUEUED");
    expect(row.amountCents).toBe(12000);
  });

  it("Org B ne modifie ni ne supprime l'événement d'Org A", async () => {
    const updated = await forOrg(ORG_B).refundEvent.updateMany({ where: { id: eventAId }, data: { code: "altéré" } });
    const deleted = await forOrg(ORG_B).refundEvent.deleteMany({ where: { id: eventAId } });
    expect(updated.count).toBe(0);
    expect(deleted.count).toBe(0);

    const row = await basePrisma.refundEvent.findUniqueOrThrow({ where: { id: eventAId } });
    expect(row.code).toBe("QUEUED");
  });

  it("Org A modifie son propre remboursement : la garde laisse passer le propriétaire", async () => {
    const updated = await forOrg(ORG_A).refund.updateMany({ where: { id: refundAId }, data: { attempts: 1 } });
    expect(updated.count).toBe(1);
    await forOrg(ORG_A).refund.updateMany({ where: { id: refundAId }, data: { attempts: 0 } });
  });

  it("une écriture forOrg(B) force l'orgId de B, même si l'appelant en fournit un autre", async () => {
    const original = await basePrisma.invoice.create({ data: { orgId: ORG_B } });
    const creditNote = await basePrisma.invoice.create({
      data: { orgId: ORG_B, docType: "CREDIT_NOTE", series: "AV", correctedInvoiceId: original.id },
    });
    const created = await forOrg(ORG_B).refund.create({
      data: { orgId: ORG_A, creditNoteId: creditNote.id, invoiceId: original.id, status: "MANUAL_REQUIRED", amountCents: 500 } as never,
    });
    const event = await forOrg(ORG_B).refundEvent.create({
      data: { orgId: ORG_A, refundId: (created as { id: string }).id, kind: "CREATED" } as never,
    });
    expect((created as { orgId: string }).orgId).toBe(ORG_B);
    expect((event as { orgId: string }).orgId).toBe(ORG_B);
  });

  it("un second remboursement pour le même avoir échoue (unique creditNoteId, garde du double remboursement)", async () => {
    await expect(
      forOrg(ORG_A).refund.create({
        data: { creditNoteId: creditNoteAId, invoiceId: originalAId, status: "QUEUED", amountCents: 12000 } as never,
      }),
    ).rejects.toThrow();
  });

  it("un événement Stripe de même identifiant n'est stocké qu'une fois ; les événements à identifiant nul passent", async () => {
    await forOrg(ORG_A).refundEvent.create({ data: { refundId: refundAId, kind: "PENDING", stripeEventId: "evt_1" } as never });
    await expect(
      forOrg(ORG_A).refundEvent.create({ data: { refundId: refundAId, kind: "PENDING", stripeEventId: "evt_1" } as never }),
    ).rejects.toThrow();

    await forOrg(ORG_A).refundEvent.create({ data: { refundId: refundAId, kind: "SUBMITTED" } as never });
    await forOrg(ORG_A).refundEvent.create({ data: { refundId: refundAId, kind: "SUCCEEDED" } as never });
  });
});
