import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { BaselineDivergenceError, bootstrapDatabase, filterBetterAuthStatements } from "./db-bootstrap";

// Spike + preuve du bootstrap de base (D-10, D-11) sur Postgres RÉEL (Testcontainers, aucun mock).
// Exception assumée D-11 : simule une instance v1.2 créée en db push — cette spec est la SEULE
// à appeler `db push` (le code de prod ne le fait jamais).
//
// Scénarios : A base vide, B déjà migrée, C héritée saine (baseline), D héritée divergente (refus,
// aucune écriture), E baseline interrompue (reprise), F installation neuve interrompue (migrate
// deploy simple, jamais de baseline).

const here = dirname(fileURLToPath(import.meta.url));
const dbPackageDir = resolve(here, "../../../packages/shared/db");
const migrationsDir = resolve(dbPackageDir, "prisma", "migrations");
const baselineDir = resolve(dbPackageDir, "prisma", "baseline");
const BASELINE_SCHEMA = resolve(baselineDir, "v1.2.schema.prisma");
const TEST_TIMEOUT_MS = 180_000;
const BETTER_AUTH_RETRIES = 8;
const PARTIAL_BASELINE_COUNT = 7;
const FRESH_INTERRUPTED_COUNT = 3;

const requireFromDb = createRequire(resolve(dbPackageDir, "package.json"));
const prismaBin = resolve(dirname(requireFromDb.resolve("prisma/package.json")), "build", "index.js");

const baselineNames = readFileSync(resolve(baselineDir, "migrations.txt"), "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean);
const migrationDirs = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const stops: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(stops.map((s) => s().catch(() => undefined)));
});

async function newDatabase(): Promise<string> {
  const pg = await startPostgres();
  stops.push(pg.stop);
  return pg.uri;
}

function runPrisma(args: string[], databaseUrl: string): void {
  execFileSync(process.execPath, [prismaBin, ...args], {
    cwd: dbPackageDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "pipe",
  });
}

function opts(databaseUrl: string): Parameters<typeof bootstrapDatabase>[0] {
  return { databaseUrl, dbPackageDir, prismaBin, log: () => undefined };
}

async function withClient<T>(databaseUrl: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Instance v1.2 : schéma créé en db push (exception D-11) + tables Better Auth minimales. */
async function legacyDatabase(): Promise<string> {
  const uri = await newDatabase();
  runPrisma(["db", "push", "--schema", BASELINE_SCHEMA, "--url", uri], uri);
  await withClient(uri, async (c) => {
    await c.query(`CREATE TABLE "user" ("id" text PRIMARY KEY)`);
    await c.query(`CREATE TABLE "session" ("id" text PRIMARY KEY, "userId" text REFERENCES "user"("id"))`);
  });
  return uri;
}

async function appliedMigrations(uri: string): Promise<string[]> {
  return withClient(uri, async (c) => {
    const res = await c.query<{ migration_name: string }>(
      `SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY migration_name`,
    );
    return res.rows.map((r) => r.migration_name);
  });
}

async function tableExists(uri: string, table: string): Promise<boolean> {
  return withClient(uri, async (c) => {
    const res = await c.query<{ ok: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`"${table}"`]);
    return res.rows[0]?.ok === true;
  });
}

describe("filterBetterAuthStatements (pur)", () => {
  it("ignore les instructions ciblant les tables Better Auth et les commentaires", () => {
    const script = [
      "-- DropForeignKey",
      'ALTER TABLE "session" DROP CONSTRAINT "session_userId_fkey";',
      "",
      "-- DropTable",
      'DROP TABLE "user";',
      'DROP INDEX "member_organizationId_idx";',
    ].join("\n");
    expect(filterBetterAuthStatements(script)).toEqual([]);
  });

  it("renvoie les écarts hors Better Auth", () => {
    const script = '-- AlterTable\nALTER TABLE "Project" DROP COLUMN "rogue";\nDROP TABLE "account";';
    expect(filterBetterAuthStatements(script)).toEqual(['ALTER TABLE "Project" DROP COLUMN "rogue"']);
  });
});

describe("bootstrapDatabase (Postgres réel)", () => {
  it("A : base vide -> migrate deploy seul", async () => {
    const uri = await newDatabase();
    const result = await bootstrapDatabase(opts(uri));
    expect(result.state).toBe("fresh");
    expect(await appliedMigrations(uri)).toEqual(migrationDirs);
  }, TEST_TIMEOUT_MS);

  it("B : base déjà migrée -> no-op", async () => {
    const uri = await newDatabase();
    await bootstrapDatabase(opts(uri));
    const before = await appliedMigrations(uri);
    const result = await bootstrapDatabase(opts(uri));
    expect(result.state).toBe("migrated");
    expect(await appliedMigrations(uri)).toEqual(before);
  }, TEST_TIMEOUT_MS);

  it("C : instance héritée saine -> baseline, backfill WR-03, Better Auth intact", async () => {
    const uri = await newDatabase();
    runPrisma(["db", "push", "--schema", BASELINE_SCHEMA, "--url", uri], uri);

    // Better Auth RÉEL (le singleton auth lit DATABASE_URL à l'import : une seule base le porte).
    process.env.DATABASE_URL = uri;
    process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-not-for-prod-min32-padding";
    process.env.BETTER_AUTH_URL = "http://localhost";
    const { runBetterAuthMigrations, closeAuthPool } = await import("@kessel/auth");
    let converged = false;
    for (let attempt = 1; attempt <= BETTER_AUTH_RETRIES && !converged; attempt++) {
      try {
        await runBetterAuthMigrations();
        converged = true;
      } catch {
        // collision de type composite parallèle : chaque passe est additive, on relance
      }
    }
    await closeAuthPool();
    expect(converged).toBe(true);

    await withClient(uri, async (c) => {
      await c.query(`INSERT INTO "organization" ("id", "name", "slug") VALUES ('org-c', 'Org C', 'org-c')`);
      await c.query(`INSERT INTO "Invoice" ("id", "orgId", "updatedAt") VALUES ('inv-c', 'org-c', now())`);
      await c.query(
        `INSERT INTO "Payment" ("id", "orgId", "invoiceId", "stripePaymentIntentId", "kind", "status", "amountCents", "updatedAt")
         VALUES ('pay-c', 'org-c', 'inv-c', 'pi_c', 'BALANCE', 'PAID', 1200, now())`,
      );
    });

    const result = await bootstrapDatabase(opts(uri));
    expect(result.state).toBe("baselined");

    const kind = await withClient(uri, async (c) => {
      const res = await c.query<{ kind: string }>(`SELECT "kind"::text AS kind FROM "Payment" WHERE "id" = 'pay-c'`);
      return res.rows[0]?.kind;
    });
    expect(kind).toBe("INVOICE");
    const applied = await appliedMigrations(uri);
    for (const name of baselineNames) expect(applied).toContain(name);
    expect(applied).toEqual(migrationDirs);
    expect(await tableExists(uri, "user")).toBe(true);
    expect(await tableExists(uri, "session")).toBe(true);
  }, TEST_TIMEOUT_MS * 2);

  it("D : instance héritée divergente -> refus UPGRADE.md, aucune écriture", async () => {
    const uri = await legacyDatabase();
    await withClient(uri, (c) => c.query(`ALTER TABLE "Project" ADD COLUMN "rogue" text`));

    const attempt = bootstrapDatabase(opts(uri));
    await expect(attempt).rejects.toBeInstanceOf(BaselineDivergenceError);
    await expect(attempt).rejects.toThrow(/UPGRADE\.md/);
    expect(await tableExists(uri, "_prisma_migrations")).toBe(false);
  }, TEST_TIMEOUT_MS);

  it("E : baseline interrompue -> reprise sans P3009/P3018", async () => {
    const uri = await legacyDatabase();
    for (const name of baselineNames.slice(0, PARTIAL_BASELINE_COUNT)) {
      runPrisma(["migrate", "resolve", "--applied", name], uri);
    }
    expect(await appliedMigrations(uri)).toHaveLength(PARTIAL_BASELINE_COUNT);

    const result = await bootstrapDatabase(opts(uri));
    expect(result.state).toBe("baselined");
    expect(await appliedMigrations(uri)).toEqual(migrationDirs);
  }, TEST_TIMEOUT_MS);

  it("F : installation neuve interrompue -> migrate deploy simple, jamais de baseline", async () => {
    const uri = await newDatabase();
    const first = baselineNames.slice(0, FRESH_INTERRUPTED_COUNT);
    await withClient(uri, async (c) => {
      for (const name of first) {
        await c.query(readFileSync(resolve(migrationsDir, name, "migration.sql"), "utf8"));
      }
    });
    for (const name of first) runPrisma(["migrate", "resolve", "--applied", name], uri);

    const result = await bootstrapDatabase(opts(uri));
    expect(result.state).toBe("migrated");
    expect(await appliedMigrations(uri)).toEqual(migrationDirs);
  }, TEST_TIMEOUT_MS);

  it("G : paiement encaissé par l'ancienne version après migrate deploy -> rattaché aux acomptes historiques au démarrage suivant", async () => {
    const uri = await newDatabase();
    await bootstrapDatabase(opts(uri));

    await withClient(uri, async (c) => {
      await c.query(`INSERT INTO "organization" ("id", "name", "slug") VALUES ('org-g', 'Org G', 'org-g')`);
      await c.query(
        `INSERT INTO "Invoice" ("id", "orgId", "updatedAt") VALUES ('inv-g6', 'org-g', now()), ('inv-g7', 'org-g', now())`,
      );
      const insertPayment = `INSERT INTO "Payment"
        ("id", "orgId", "invoiceId", "stripePaymentIntentId", "kind", "status", "amountCents", "paidAt", "updatedAt")
        VALUES ($1, 'org-g', $2, $3, $4::"PaymentKind", $5::"PaymentStatus", 1000, $6, '2026-05-10T10:00:00Z')`;
      const rows: Array<[string, string | null, string, string, string, string | null]> = [
        ["pay-g1", null, "pi_g1", "DEPOSIT", "PAID", null],
        ["pay-g2", null, "pi_g2", "BALANCE", "PAID", null],
        ["pay-g3", null, "pi_g3", "INVOICE", "PAID", null],
        ["pay-g4", null, "pi_g4", "DEPOSIT", "PAID", "2026-06-01T10:00:00Z"],
        ["pay-g5", null, "pi_g5", "DEPOSIT", "PENDING", null],
        ["pay-g6", null, "pi_g6", "DEPOSIT", "PAID", null],
        ["pay-g7", "inv-g7", "pi_g7", "BALANCE", "PAID", null],
      ];
      for (const row of rows) await c.query(insertPayment, row);
      await c.query(
        `INSERT INTO "Invoice" ("id", "orgId", "depositPaymentId", "updatedAt") VALUES ('inv-g6-dep', 'org-g', 'pay-g6', now())`,
      );
    });

    type PaymentRow = { id: string; paidAt: Date | null; updatedAt: Date; legacyUninvoiced: boolean; legacySweptAt: Date | null };
    const read = () =>
      withClient(uri, async (c) => {
        const res = await c.query<PaymentRow>(
          `SELECT "id", "paidAt", "updatedAt", "legacyUninvoiced", "legacySweptAt" FROM "Payment" ORDER BY "id"`,
        );
        return new Map(res.rows.map((r) => [r.id, r]));
      });

    const before = await read();
    const result = await bootstrapDatabase(opts(uri));
    expect(result.state).toBe("migrated");

    const after = await read();
    for (const id of ["pay-g1", "pay-g2"]) {
      expect(after.get(id)?.legacyUninvoiced).toBe(true);
      expect(after.get(id)?.paidAt).toEqual(after.get(id)?.updatedAt);
      expect(after.get(id)?.legacySweptAt).not.toBeNull();
    }
    for (const id of ["pay-g3", "pay-g4", "pay-g5", "pay-g6", "pay-g7"]) {
      expect(after.get(id)?.legacySweptAt).toBeNull();
    }
    for (const id of ["pay-g3", "pay-g6", "pay-g7"]) {
      expect(after.get(id)?.legacyUninvoiced).toBe(false);
      expect(after.get(id)?.paidAt).toEqual(after.get(id)?.updatedAt);
    }
    expect(after.get("pay-g4")?.legacyUninvoiced).toBe(false);
    expect(after.get("pay-g4")?.paidAt).toEqual(before.get("pay-g4")?.paidAt);
    expect(after.get("pay-g4")?.paidAt).not.toBeNull();
    expect(after.get("pay-g5")?.legacyUninvoiced).toBe(false);
    expect(after.get("pay-g5")?.paidAt).toBeNull();

    await bootstrapDatabase(opts(uri));
    expect(await read()).toEqual(after);
  }, TEST_TIMEOUT_MS);

  it("H : le point d entrée du conteneur sort en code 2 sur une instance héritée divergente, sans rien écrire (PROD-03)", async () => {
    const uri = await legacyDatabase();
    await withClient(uri, (c) => c.query(`ALTER TABLE "Project" ADD COLUMN "rogue" text`));
    const repoRoot = resolve(dbPackageDir, "../../..");
    const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");

    const run = spawnSync(process.execPath, [tsxCli, "apps/api/src/migrate-entrypoint.ts"], {
      cwd: repoRoot,
      env: {
        ...process.env,
        DATABASE_URL: uri,
        BETTER_AUTH_URL: "http://localhost",
        BETTER_AUTH_SECRET: "migrate-baseline-spec-secret-0123456789",
        TSX_TSCONFIG_PATH: resolve(repoRoot, "apps/api/tsconfig.json"),
      },
      encoding: "utf8",
      timeout: TEST_TIMEOUT_MS,
    });

    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/UPGRADE.md/);
    expect(await tableExists(uri, "_prisma_migrations")).toBe(false);
  }, TEST_TIMEOUT_MS);
});
