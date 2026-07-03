import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenException } from "@nestjs/common";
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
      service.updateTimeEntry(ORG, id, { description: "tentative d'édition" }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("deleteTimeEntry sur une entrée FACTURÉE (invoicedAt non-null) -> ForbiddenException (403)", async () => {
    const id = await seedEntry();
    await forOrg(ORG).timeEntry.update({ where: { id }, data: { invoicedAt: new Date() } as never });

    await expect(service.deleteTimeEntry(ORG, id)).rejects.toBeInstanceOf(ForbiddenException);

    // L'entrée existe toujours (la suppression a été refusée).
    const still = await forOrg(ORG).timeEntry.findFirst({ where: { id } });
    expect(still).not.toBeNull();
  });

  it("une entrée NON facturée (invoicedAt null) reste éditable puis supprimable", async () => {
    const id = await seedEntry();

    const updated = await service.updateTimeEntry(ORG, id, { description: "modifiée", durationMinutes: 120 });
    expect(updated.description).toBe("modifiée");
    expect(updated.durationMinutes).toBe(120);

    await service.deleteTimeEntry(ORG, id);
    const gone = await forOrg(ORG).timeEntry.findFirst({ where: { id } });
    expect(gone).toBeNull();
  });
});
