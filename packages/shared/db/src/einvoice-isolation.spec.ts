import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { startPostgres } from "../../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../../tests/setup/migrations";

// Test d'ISOLATION CROSS-TENANT de EInvoiceConnection, InvoiceTransmission, InvoiceTransmissionEvent
// (v1.3 Phase 6, EINV-01..03, T-06-504) et InvoiceCollectionNotice (v1.3 Phase 7, EINV-04, T-07-21, T-07-22)
// — real Postgres, AUCUN mock.
// Org B ne lit, ne modifie et ne supprime jamais une connexion PA, une transmission, un événement ou une
// notification d'encaissement d'Org A.

const ORG_A = "org-einv-iso-A";
const ORG_B = "org-einv-iso-B";

type ForOrg = typeof import("./tenant-client").forOrg;
type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("einvoice-isolation: Org B cannot reach Org A EInvoiceConnection / InvoiceTransmission / InvoiceTransmissionEvent (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let connectionAId: string;
  let invoiceAId: string;
  let transmissionAId: string;
  let eventAId: string;
  let noticeAId: string;
  const occurredAt = new Date("2026-11-26T10:00:00Z");

  beforeAll(async () => {
    pg = await startPostgres();
    applyMigrations(pg.uri);

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg } = await import("./tenant-client"));
    ({ basePrisma, closeDb } = await import("./client"));

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-einv-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-einv-b" } });

    const connectionA = await forOrg(ORG_A).eInvoiceConnection.create({
      data: { status: "ACTIVE", env: "sandbox", companySiren: "123456789" } as never,
    });
    connectionAId = (connectionA as { id: string }).id;
    await forOrg(ORG_B).eInvoiceConnection.create({ data: { status: "BLOCKED" } as never });

    const invoiceA = await basePrisma.invoice.create({ data: { orgId: ORG_A } });
    const invoiceB = await basePrisma.invoice.create({ data: { orgId: ORG_B } });
    invoiceAId = invoiceA.id;

    const transmissionA = await forOrg(ORG_A).invoiceTransmission.create({
      data: { invoiceId: invoiceA.id, status: "PENDING" } as never,
    });
    transmissionAId = (transmissionA as { id: string }).id;
    const transmissionB = await forOrg(ORG_B).invoiceTransmission.create({
      data: { invoiceId: invoiceB.id, status: "PENDING" } as never,
    });

    const eventA = await forOrg(ORG_A).invoiceTransmissionEvent.create({
      data: { transmissionId: transmissionAId, kind: "QUEUED", occurredAt } as never,
    });
    eventAId = (eventA as { id: string }).id;
    await forOrg(ORG_B).invoiceTransmissionEvent.create({
      data: { transmissionId: (transmissionB as { id: string }).id, kind: "QUEUED", occurredAt } as never,
    });

    const noticeA = await forOrg(ORG_A).invoiceCollectionNotice.create({
      data: { invoiceId: invoiceA.id, transmissionId: transmissionAId, status: "QUEUED", reportedData: [], paidOn: "2026-11-26" } as never,
    });
    noticeAId = (noticeA as { id: string }).id;
    await forOrg(ORG_B).invoiceCollectionNotice.create({
      data: {
        invoiceId: invoiceB.id,
        transmissionId: (transmissionB as { id: string }).id,
        status: "QUEUED",
        reportedData: [],
        paidOn: "2026-11-26",
      } as never,
    });
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("garde-fou anti faux-vert : Org A lit sa propre connexion, sa transmission et son événement", async () => {
    const connections = await forOrg(ORG_A).eInvoiceConnection.findMany();
    const transmissions = await forOrg(ORG_A).invoiceTransmission.findMany();
    const events = await forOrg(ORG_A).invoiceTransmissionEvent.findMany();
    expect(connections.map((c: { status: string }) => c.status)).toEqual(["ACTIVE"]);
    expect(transmissions).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it("Org B ne lit aucune connexion d'Org A (findMany, findFirst, count)", async () => {
    const list = await forOrg(ORG_B).eInvoiceConnection.findMany();
    expect(list.map((c: { status: string }) => c.status)).toEqual(["BLOCKED"]);
    expect(await forOrg(ORG_B).eInvoiceConnection.findFirst({ where: { id: connectionAId } })).toBeNull();
    expect(await forOrg(ORG_B).eInvoiceConnection.count({ where: { id: connectionAId } })).toBe(0);
  });

  it("Org B ne lit aucune transmission d'Org A (findMany, findFirst, count)", async () => {
    const list = await forOrg(ORG_B).invoiceTransmission.findMany();
    expect(list).toHaveLength(1);
    expect(await forOrg(ORG_B).invoiceTransmission.findFirst({ where: { id: transmissionAId } })).toBeNull();
    expect(await forOrg(ORG_B).invoiceTransmission.findFirst({ where: { invoiceId: invoiceAId } })).toBeNull();
    expect(await forOrg(ORG_B).invoiceTransmission.count({ where: { id: transmissionAId } })).toBe(0);
  });

  it("Org B ne lit aucun événement d'Org A (findMany, findFirst, count)", async () => {
    const list = await forOrg(ORG_B).invoiceTransmissionEvent.findMany();
    expect(list).toHaveLength(1);
    expect(await forOrg(ORG_B).invoiceTransmissionEvent.findFirst({ where: { id: eventAId } })).toBeNull();
    expect(await forOrg(ORG_B).invoiceTransmissionEvent.count({ where: { transmissionId: transmissionAId } })).toBe(0);
  });

  it("Org B ne lit aucune notification d'encaissement d'Org A (findMany, findFirst, count)", async () => {
    const own = await forOrg(ORG_A).invoiceCollectionNotice.findMany();
    expect(own).toHaveLength(1);
    const list = await forOrg(ORG_B).invoiceCollectionNotice.findMany();
    expect(list).toHaveLength(1);
    expect(await forOrg(ORG_B).invoiceCollectionNotice.findFirst({ where: { id: noticeAId } })).toBeNull();
    expect(await forOrg(ORG_B).invoiceCollectionNotice.findFirst({ where: { invoiceId: invoiceAId } })).toBeNull();
    expect(await forOrg(ORG_B).invoiceCollectionNotice.count({ where: { id: noticeAId } })).toBe(0);
  });

  it("Org B ne modifie ni ne supprime la notification d'encaissement d'Org A", async () => {
    const updated = await forOrg(ORG_B).invoiceCollectionNotice.updateMany({
      where: { id: noticeAId },
      data: { status: "FAILED" },
    });
    const deleted = await forOrg(ORG_B).invoiceCollectionNotice.deleteMany({ where: { id: noticeAId } });
    expect(updated.count).toBe(0);
    expect(deleted.count).toBe(0);

    const row = await basePrisma.invoiceCollectionNotice.findUniqueOrThrow({ where: { id: noticeAId } });
    expect(row.status).toBe("QUEUED");
  });

  it("Org B ne modifie ni ne supprime la connexion d'Org A", async () => {
    const updated = await forOrg(ORG_B).eInvoiceConnection.updateMany({
      where: { id: connectionAId },
      data: { status: "DISCONNECTED" },
    });
    const deleted = await forOrg(ORG_B).eInvoiceConnection.deleteMany({ where: { id: connectionAId } });
    expect(updated.count).toBe(0);
    expect(deleted.count).toBe(0);

    const row = await basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { id: connectionAId } });
    expect(row.status).toBe("ACTIVE");
  });

  it("Org B ne modifie ni ne supprime la transmission ni l'événement d'Org A", async () => {
    const updatedT = await forOrg(ORG_B).invoiceTransmission.updateMany({
      where: { id: transmissionAId },
      data: { status: "FAILED" },
    });
    const deletedT = await forOrg(ORG_B).invoiceTransmission.deleteMany({ where: { id: transmissionAId } });
    const updatedE = await forOrg(ORG_B).invoiceTransmissionEvent.updateMany({
      where: { id: eventAId },
      data: { reason: "altéré" },
    });
    const deletedE = await forOrg(ORG_B).invoiceTransmissionEvent.deleteMany({ where: { id: eventAId } });
    expect(updatedT.count).toBe(0);
    expect(deletedT.count).toBe(0);
    expect(updatedE.count).toBe(0);
    expect(deletedE.count).toBe(0);

    const transmission = await basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { id: transmissionAId } });
    const event = await basePrisma.invoiceTransmissionEvent.findUniqueOrThrow({ where: { id: eventAId } });
    expect(transmission.status).toBe("PENDING");
    expect(event.reason).toBeNull();
  });

  it("une écriture forOrg(B) force l'orgId de B, même si l'appelant en fournit un autre", async () => {
    const invoice = await basePrisma.invoice.create({ data: { orgId: ORG_B } });
    const created = await forOrg(ORG_B).invoiceTransmission.create({
      data: { orgId: ORG_A, invoiceId: invoice.id, status: "PENDING" } as never,
    });
    expect((created as { orgId: string }).orgId).toBe(ORG_B);
  });

  it("une seconde connexion pour la même org échoue (unique orgId)", async () => {
    await expect(
      forOrg(ORG_A).eInvoiceConnection.create({ data: { status: "ACTIVE" } as never }),
    ).rejects.toThrow();
  });

  it("une seconde transmission pour la même facture échoue (unique invoiceId)", async () => {
    await expect(
      forOrg(ORG_A).invoiceTransmission.create({ data: { invoiceId: invoiceAId, status: "PENDING" } as never }),
    ).rejects.toThrow();
  });

  it("une seconde notification pour la même transmission ou la même facture échoue (uniques, garde d'idempotence du 212)", async () => {
    await expect(
      forOrg(ORG_A).invoiceCollectionNotice.create({
        data: { invoiceId: invoiceAId, transmissionId: transmissionAId, status: "QUEUED", reportedData: [], paidOn: "2026-11-26" } as never,
      }),
    ).rejects.toThrow();

    const otherInvoice = await basePrisma.invoice.create({ data: { orgId: ORG_A } });
    await expect(
      forOrg(ORG_A).invoiceCollectionNotice.create({
        data: { invoiceId: otherInvoice.id, transmissionId: transmissionAId, status: "QUEUED", reportedData: [], paidOn: "2026-11-26" } as never,
      }),
    ).rejects.toThrow();
  });

  it("une écriture forOrg(B) force l'orgId de B sur la notification", async () => {
    const invoice = await basePrisma.invoice.create({ data: { orgId: ORG_B } });
    const transmission = await forOrg(ORG_B).invoiceTransmission.create({
      data: { invoiceId: invoice.id, status: "DEPOSITED" } as never,
    });
    const created = await forOrg(ORG_B).invoiceCollectionNotice.create({
      data: {
        orgId: ORG_A,
        invoiceId: invoice.id,
        transmissionId: (transmission as { id: string }).id,
        status: "NOT_DUE",
        reportedData: [],
        paidOn: "2026-11-26",
      } as never,
    });
    expect((created as { orgId: string }).orgId).toBe(ORG_B);
  });

  it("supprimer la transmission emporte sa notification d'encaissement (cascade)", async () => {
    const invoice = await basePrisma.invoice.create({ data: { orgId: ORG_A } });
    const transmission = await forOrg(ORG_A).invoiceTransmission.create({
      data: { invoiceId: invoice.id, status: "DEPOSITED" } as never,
    });
    const transmissionId = (transmission as { id: string }).id;
    await forOrg(ORG_A).invoiceCollectionNotice.create({
      data: { invoiceId: invoice.id, transmissionId, status: "QUEUED", reportedData: [], paidOn: "2026-11-26" } as never,
    });
    expect(await basePrisma.invoiceCollectionNotice.count({ where: { transmissionId } })).toBe(1);

    await forOrg(ORG_A).invoiceTransmission.deleteMany({ where: { id: transmissionId } });
    expect(await basePrisma.invoiceCollectionNotice.count({ where: { transmissionId } })).toBe(0);
  });

  it("un événement PA de même paEventId n'est stocké qu'une fois ; les événements à paEventId nul passent", async () => {
    await forOrg(ORG_A).invoiceTransmissionEvent.create({
      data: { transmissionId: transmissionAId, kind: "PA_LIFECYCLE", paEventId: "42", lifecycleCode: "200", occurredAt } as never,
    });
    await expect(
      forOrg(ORG_A).invoiceTransmissionEvent.create({
        data: { transmissionId: transmissionAId, kind: "PA_LIFECYCLE", paEventId: "42", lifecycleCode: "200", occurredAt } as never,
      }),
    ).rejects.toThrow();

    await forOrg(ORG_A).invoiceTransmissionEvent.create({
      data: { transmissionId: transmissionAId, kind: "SENT", occurredAt } as never,
    });
    await forOrg(ORG_A).invoiceTransmissionEvent.create({
      data: { transmissionId: transmissionAId, kind: "FAILED", occurredAt } as never,
    });
  });

  it("supprimer l'org A emporte ses quatre lignes (cascade)", async () => {
    const client = new Client({ connectionString: pg.uri });
    await client.connect();
    try {
      await client.query(`DELETE FROM "organization" WHERE id = $1`, [ORG_A]);
    } finally {
      await client.end();
    }
    expect(await basePrisma.eInvoiceConnection.count({ where: { orgId: ORG_A } })).toBe(0);
    expect(await basePrisma.invoiceTransmission.count({ where: { orgId: ORG_A } })).toBe(0);
    expect(await basePrisma.invoiceTransmissionEvent.count({ where: { orgId: ORG_A } })).toBe(0);
    expect(await basePrisma.invoiceCollectionNotice.count({ where: { orgId: ORG_A } })).toBe(0);
    // Org B reste intacte.
    expect(await basePrisma.eInvoiceConnection.count({ where: { orgId: ORG_B } })).toBe(1);
  });
});
