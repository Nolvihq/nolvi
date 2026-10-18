import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { TIME_ENTRY_ERRORS, TimeEntryStatus } from "@kessel/shared";
import { startPostgres } from "../../../tests/setup/testcontainers";

// Test d'INTÉGRATION du verrou de facturation TimeEntry (TIME-07) — real Postgres via Testcontainers.
// Prouve qu'une saisie de temps FACTURÉE (invoicedAt non-null) est verrouillée en lecture seule :
//   - updateTimeEntry sur une entrée facturée -> ForbiddenException (403) ;
//   - deleteTimeEntry sur une entrée facturée -> ForbiddenException (403) ;
//   - une entrée NON facturée (invoicedAt null) reste éditable/supprimable normalement.
// La garde est un `updateMany/deleteMany where invoicedAt:null` count-checké (pas de course
// read-then-write) : count===0 distingue 404 (inexistante) de 403 (verrouillée).

const here = dirname(fileURLToPath(import.meta.url)); // packages/timetrack/src
const dbPackageDir = resolve(here, "../../shared/db"); // packages/shared/db

const ORG = "org-tt-lock";

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type TimetrackServiceCtor = typeof import("./timetrack.service").TimetrackService;

describe("TimetrackService: verrou de facturation TIME-07 (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let service: InstanceType<TimetrackServiceCtor>;
  let projectId: string;

  async function seedEntry(): Promise<string> {
    const dto = await service.createTimeEntry(ORG, "user-lock", {
      projectId,
      date: "2026-07-01",
      durationMinutes: 60,
      description: "Entrée",
    });
    return dto.id;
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
    const { TimetrackService } = await import("./timetrack.service");
    service = new TimetrackService();

    await basePrisma.organization.create({ data: { id: ORG, name: "Org Lock", slug: "org-tt-lock" } });

    const contact = await forOrg(ORG).contact.create({
      data: { name: "Client", email: "c@org.test" } as never,
    });
    const deal = await forOrg(ORG).deal.create({
      data: { title: "Deal", contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await forOrg(ORG).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: "Proposition",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await forOrg(ORG).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: "Project",
        budgetSnapshot: { total: "0.00" },
        hourlyRate: "100.00",
      } as never,
    });
    projectId = (project as { id: string }).id;
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("updateTimeEntry sur une entrée FACTURÉE (invoicedAt non-null) -> ForbiddenException (403)", async () => {
    const id = await seedEntry();
    // Poser le verrou directement (simule le claim d'une facture DRAFT).
    await forOrg(ORG).timeEntry.update({ where: { id }, data: { invoicedAt: new Date() } as never });

    await expect(
      service.updateTimeEntry(ORG, "user-lock", id, { description: "tentative d'édition" }),
    ).rejects.toThrow(TIME_ENTRY_ERRORS.INVOICED);
  });

  it("deleteTimeEntry sur une entrée FACTURÉE (invoicedAt non-null) -> ForbiddenException (403)", async () => {
    const id = await seedEntry();
    await forOrg(ORG).timeEntry.update({ where: { id }, data: { invoicedAt: new Date() } as never });

    await expect(service.deleteTimeEntry(ORG, "user-lock", id)).rejects.toThrow(
      TIME_ENTRY_ERRORS.INVOICED,
    );

    // L'entrée existe toujours (la suppression a été refusée).
    const still = await forOrg(ORG).timeEntry.findFirst({ where: { id } });
    expect(still).not.toBeNull();
  });

  it("une entrée NON facturée (invoicedAt null) reste éditable puis supprimable", async () => {
    const id = await seedEntry();

    const updated = await service.updateTimeEntry(ORG, "user-lock", id, {
      description: "modifiée",
      durationMinutes: 120,
    });
    expect(updated.description).toBe("modifiée");
    expect(updated.durationMinutes).toBe(120);

    await service.deleteTimeEntry(ORG, "user-lock", id);
    const gone = await forOrg(ORG).timeEntry.findFirst({ where: { id } });
    expect(gone).toBeNull();
  });

  // --- Plan 05-03 : garde auteur (D-11) + statut (D-12) + REJECTED -> DRAFT ---
  const OTHER = "user-other";
  const setRow = (id: string, data: Record<string, unknown>) =>
    forOrg(ORG).timeEntry.update({ where: { id }, data: data as never });
  const readRow = async (id: string) =>
    (await forOrg(ORG).timeEntry.findFirst({ where: { id } })) as unknown as {
      status: string;
      durationMinutes: number;
      approvedById: string | null;
      approvedAt: Date | null;
    } | null;

  it("update par un AUTRE membre -> 403 NOT_AUTHOR, ligne inchangée", async () => {
    const id = await seedEntry();
    await expect(service.updateTimeEntry(ORG, OTHER, id, { durationMinutes: 999 })).rejects.toThrow(
      TIME_ENTRY_ERRORS.NOT_AUTHOR,
    );
    expect((await readRow(id))?.durationMinutes).toBe(60);
  });

  it("delete par un AUTRE membre -> 403 NOT_AUTHOR, ligne conservée", async () => {
    const id = await seedEntry();
    await expect(service.deleteTimeEntry(ORG, OTHER, id)).rejects.toThrow(TIME_ENTRY_ERRORS.NOT_AUTHOR);
    expect(await readRow(id)).not.toBeNull();
  });

  it.each([TimeEntryStatus.SUBMITTED, TimeEntryStatus.APPROVED])(
    "update/delete d'une saisie %s -> 403 LOCKED_STATUS, ligne inchangée",
    async (status) => {
      const id = await seedEntry();
      await setRow(id, { status });
      await expect(service.updateTimeEntry(ORG, "user-lock", id, { durationMinutes: 999 })).rejects.toThrow(
        TIME_ENTRY_ERRORS.LOCKED_STATUS,
      );
      await expect(service.deleteTimeEntry(ORG, "user-lock", id)).rejects.toThrow(
        TIME_ENTRY_ERRORS.LOCKED_STATUS,
      );
      const row = await readRow(id);
      expect(row?.status).toBe(status);
      expect(row?.durationMinutes).toBe(60);
    },
  );

  it("update d'une saisie REJECTED -> repasse DRAFT, approbation effacée, durée persistée", async () => {
    const id = await seedEntry();
    await setRow(id, { status: TimeEntryStatus.REJECTED, approvedById: "owner-x", approvedAt: new Date() });
    const dto = await service.updateTimeEntry(ORG, "user-lock", id, { durationMinutes: 90 });
    expect(dto.status).toBe(TimeEntryStatus.DRAFT);
    expect(dto.approvedById).toBeNull();
    expect(dto.approvedAt).toBeNull();
    expect(dto.durationMinutes).toBe(90);
    const row = await readRow(id);
    expect(row?.status).toBe("DRAFT");
    expect(row?.approvedById).toBeNull();
  });

  it("delete d'une saisie REJECTED de l'auteur -> réussit", async () => {
    const id = await seedEntry();
    await setRow(id, { status: TimeEntryStatus.REJECTED });
    await service.deleteTimeEntry(ORG, "user-lock", id);
    expect(await readRow(id)).toBeNull();
  });

  it("update/delete d'un id inconnu -> NotFoundException NOT_FOUND", async () => {
    const unknown = "00000000-0000-0000-0000-000000000000";
    await expect(service.updateTimeEntry(ORG, "user-lock", unknown, { durationMinutes: 5 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.deleteTimeEntry(ORG, "user-lock", unknown)).rejects.toThrow(
      TIME_ENTRY_ERRORS.NOT_FOUND,
    );
  });

  it("transitionStatus SUBMITTED par un autre membre -> NOT_AUTHOR (reste DRAFT) ; par l'auteur -> SUBMITTED", async () => {
    const id = await seedEntry();
    await expect(
      service.transitionStatus(ORG, id, TimeEntryStatus.SUBMITTED, OTHER),
    ).rejects.toThrow(TIME_ENTRY_ERRORS.NOT_AUTHOR);
    expect((await readRow(id))?.status).toBe("DRAFT");
    const dto = await service.transitionStatus(ORG, id, TimeEntryStatus.SUBMITTED, "user-lock");
    expect(dto.status).toBe(TimeEntryStatus.SUBMITTED);
  });

  it("transitionStatus APPROVED par l'owner fige approvedById", async () => {
    const id = await seedEntry();
    await service.transitionStatus(ORG, id, TimeEntryStatus.SUBMITTED, "user-lock");
    const dto = await service.transitionStatus(ORG, id, TimeEntryStatus.APPROVED, "owner-1");
    expect(dto.status).toBe(TimeEntryStatus.APPROVED);
    expect(dto.approvedById).toBe("owner-1");
  });

  // --- CR-01 : décisions concurrentes / saisie facturée ---
  async function seedSubmitted(): Promise<string> {
    const id = await seedEntry();
    await service.transitionStatus(ORG, id, TimeEntryStatus.SUBMITTED, "user-lock");
    return id;
  }

  it("CR-01 A : décision concurrente committée pendant l'attente -> APPROVED reste APPROVED", async () => {
    const id = await seedSubmitted();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));

    const concurrent = forOrg(ORG).$transaction(async (tx) => {
      await tx.timeEntry.update({
        where: { id },
        data: { status: TimeEntryStatus.APPROVED, approvedById: "owner-A", approvedAt: new Date() } as never,
      });
      locked();
      await gate;
    });
    await lockTaken;

    const loser = service.transitionStatus(ORG, id, TimeEntryStatus.REJECTED, "owner-B");
    const settled = loser.then(
      () => "fulfilled",
      (e: unknown) => e,
    );
    await new Promise((r) => setTimeout(r, 200));
    release();
    await concurrent;

    const outcome = await settled;
    expect(outcome).not.toBe("fulfilled");
    const row = await readRow(id);
    expect(row?.status).toBe("APPROVED");
    expect(row?.approvedById).toBe("owner-A");
  });

  it("CR-01 B : approve et reject simultanés -> un seul gagne, statut final cohérent", async () => {
    const id = await seedSubmitted();
    const results = await Promise.allSettled([
      service.transitionStatus(ORG, id, TimeEntryStatus.APPROVED, "owner-1"),
      service.transitionStatus(ORG, id, TimeEntryStatus.REJECTED, "owner-2"),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    const winner = (fulfilled[0] as PromiseFulfilledResult<{ status: string }>).value;
    expect((await readRow(id))?.status).toBe(winner.status);
  });

  it("CR-01 C : transition sur saisie facturée -> 403 INVOICED, statut inchangé", async () => {
    const id = await seedSubmitted();
    await setRow(id, { invoicedAt: new Date() });
    const err = await service
      .transitionStatus(ORG, id, TimeEntryStatus.APPROVED, "owner-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as Error).message).toBe(TIME_ENTRY_ERRORS.INVOICED);
    expect((await readRow(id))?.status).toBe("SUBMITTED");
  });
});
