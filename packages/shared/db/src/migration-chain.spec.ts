import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Rejeu de la CHAÎNE DE MIGRATIONS versionnées (Phase 5, T-05-03) — real Postgres, AUCUN mock.
// Les autres specs utilisent `db push` depuis schema.prisma ; ici on applique le SQL versionné
// (`migrate deploy`) sur une base vide puis on exige un diff vide contre schema.prisma (0 dérive).

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, ".."); // packages/shared/db
const migrationsDir = resolve(packageDir, "prisma", "migrations");
const TIMER_MIGRATION = "20261018100000_v1_2_timer_ui";

type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("migration-chain: migrate deploy sur Postgres vide = schema.prisma (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let prismaBin: string;

  beforeAll(async () => {
    pg = await startPostgres();

    const require = createRequire(import.meta.url);
    prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    execFileSync(process.execPath, [prismaBin, "migrate", "deploy"], {
      cwd: packageDir,
      env: { ...process.env, DATABASE_URL: pg.uri },
      stdio: "inherit",
    });

    process.env.DATABASE_URL = pg.uri;
    ({ basePrisma, closeDb } = await import("./client"));
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("chaque dossier de migration est appliqué (finished_at non nul), dont v1_2_timer_ui", async () => {
    const dirs = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const rows = await basePrisma.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    const applied = rows.map((r) => r.migration_name);
    expect(applied.sort()).toEqual([...dirs].sort());
    expect(applied).toContain(TIMER_MIGRATION);
  });

  it("diff vide entre la base migrée et schema.prisma (--exit-code = 0, pas de dérive)", () => {
    const res = spawnSync(
      process.execPath,
      [prismaBin, "migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"],
      { cwd: packageDir, env: { ...process.env, DATABASE_URL: pg.uri }, encoding: "utf8" },
    );
    expect(res.status, `${res.stdout}${res.stderr}`).toBe(0);
  });

  it("la migration (pas un push) a rendu TimeEntry.description nullable et créé TimerSession", async () => {
    const nullable = await basePrisma.$queryRaw<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_name = 'TimeEntry' AND column_name = 'description'`;
    expect(nullable[0]?.is_nullable).toBe("YES");

    const tables = await basePrisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'TimerSession'`;
    expect(tables).toHaveLength(1);
  });
});
