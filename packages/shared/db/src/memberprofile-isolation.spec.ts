import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Test d'ISOLATION CROSS-TENANT de MemberProfile (Phase 4, D-11, T-04-01/T-04-02) — real Postgres, AUCUN mock.
// MemberProfile porte une donnée salariale (costRate) : Org B ne doit JAMAIS la lire, la modifier, la
// supprimer ni l'écraser (upsert sur la clé composite orgId_userId). Garde-fou anti faux-vert inclus.

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, ".."); // packages/shared/db

const ORG_A = "org-mp-iso-A";
const ORG_B = "org-mp-iso-B";
const USER_1 = "user-1";
const USER_2 = "user-2";

type ForOrg = typeof import("./tenant-client").forOrg;
type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("memberprofile-isolation: Org B cannot read/write Org A MemberProfile (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let profileAId: string;

  beforeAll(async () => {
    pg = await startPostgres();

    // [BLOCKING] push du schéma sur le Postgres réel avant toute assertion.
    const require = createRequire(import.meta.url);
    const prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    const schemaPath = resolve(packageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: packageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg } = await import("./tenant-client"));
    ({ basePrisma, closeDb } = await import("./client"));

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-mp-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-mp-b" } });

    const profileA = await forOrg(ORG_A).memberProfile.create({
      data: { userId: USER_1, weeklyCapacityHours: "30.00", costRate: "55.50" } as never,
    });
    profileAId = (profileA as { id: string }).id;
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  async function readA() {
    const row = await basePrisma.memberProfile.findUniqueOrThrow({ where: { id: profileAId } });
    return { costRate: row.costRate?.toString(), capacity: row.weeklyCapacityHours.toString() };
  }

  it("anti faux-vert : forOrg(org-A) voit son propre profil (1 ligne, orgId réel)", async () => {
    const ownA = await forOrg(ORG_A).memberProfile.findMany();
    expect(ownA).toHaveLength(1);
    expect(ownA[0]?.orgId).toBe(ORG_A);
  });

  it("Org B ne lit JAMAIS un profil d'Org A (findMany + findFirst ciblé)", async () => {
    expect(await forOrg(ORG_B).memberProfile.findMany()).toEqual([]);
    expect(await forOrg(ORG_B).memberProfile.findFirst({ where: { userId: USER_1 } })).toBeNull();
  });

  it("Org B ne modifie JAMAIS un profil d'Org A (updateMany -> count 0, costRate inchangé)", async () => {
    const res = await forOrg(ORG_B).memberProfile.updateMany({
      where: { userId: USER_1 },
      data: { costRate: "1.00" } as never,
    });
    expect(res.count).toBe(0);
    expect((await readA()).costRate).toBe("55.5");
  });

  it("Org B ne supprime JAMAIS un profil d'Org A (deleteMany -> count 0)", async () => {
    const res = await forOrg(ORG_B).memberProfile.deleteMany({ where: { userId: USER_1 } });
    expect(res.count).toBe(0);
    expect(await basePrisma.memberProfile.count()).toBe(1);
  });

  it("upsert d'Org B sur le même userId crée une ligne SÉPARÉE et n'écrase pas celle d'A", async () => {
    const created = await forOrg(ORG_B).memberProfile.upsert({
      where: { orgId_userId: { orgId: ORG_B, userId: USER_1 } },
      create: { userId: USER_1, weeklyCapacityHours: "20.00", costRate: "99.00" } as never,
      update: { costRate: "99.00" } as never,
    });
    expect((created as { orgId: string }).orgId).toBe(ORG_B);
    expect(await basePrisma.memberProfile.count()).toBe(2);
    expect(await readA()).toEqual({ costRate: "55.5", capacity: "30" });
  });

  it("upsert d'Org B visant la clé composite d'Org A n'écrase pas A (where re-scopé, échec fermé)", async () => {
    // where re-scopé sur orgId B => pas de match => create(orgId B) heurte la ligne B existante (échec fermé).
    await expect(
      forOrg(ORG_B).memberProfile.upsert({
        where: { orgId_userId: { orgId: ORG_A, userId: USER_1 } },
        create: { userId: USER_1, costRate: "77.00" } as never,
        update: { costRate: "77.00" } as never,
      }),
    ).rejects.toThrow();
    expect(await readA()).toEqual({ costRate: "55.5", capacity: "30" });
  });

  it("défauts : profil créé avec le seul userId => capacité 35 h, costRate null", async () => {
    const p = await forOrg(ORG_A).memberProfile.create({ data: { userId: USER_2 } as never });
    expect(p.weeklyCapacityHours.toString()).toBe("35");
    expect(p.costRate).toBeNull();
  });
});
