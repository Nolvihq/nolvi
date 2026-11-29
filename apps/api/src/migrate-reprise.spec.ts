import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
// Import direct : l'index de @kessel/auth charge auth.ts, qui exige DATABASE_URL dès l'import. grandfather.ts n'en lit aucune.
import { GRANDFATHER_MARKER } from "../../../packages/auth/src/grandfather";
import { startPostgres } from "../../../tests/setup/testcontainers";

// Régression d'exécution de G-07-22 sur Postgres RÉEL (Testcontainers, aucun mock). L'entrypoint de migration
// (apps/api/src/migrate-entrypoint.ts) lancé une seule fois enchaîne Prisma, Better Auth puis la reprise D-06 des
// comptes existants. Avant G-07-22, un bloc d'auto-exécution inliné par le bundle lançait une seconde migration
// Better Auth en parallèle puis quittait avant la reprise : le marqueur InstanceState n'était jamais écrit.

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../../..");
const ENTRYPOINT = "apps/api/src/migrate-entrypoint.ts";
const TEST_TIMEOUT_MS = 180_000;
const DUMMY_AUTH_SECRET = "0123456789abcdef".repeat(4);

const STEP_PRISMA = "Prisma migrations appliquées";
const STEP_BETTER_AUTH = "Better Auth migrations applied (auth tables additives).";
const STEP_REPRISE = "Reprise des comptes existants";
const FORBIDDEN_SELF_RUN = "organization/member/role + auth tables";

let databaseUrl = "";
let stopPostgres: () => Promise<void> = async () => undefined;

beforeAll(async () => {
  const pg = await startPostgres();
  databaseUrl = pg.uri;
  stopPostgres = pg.stop;
}, TEST_TIMEOUT_MS);

afterAll(async () => {
  await stopPostgres();
});

type MigrationRun = { status: number | null; output: string };

/** Lance l'entrypoint une fois, depuis la racine du dépôt, avec le même environnement tsx que la migration de dev. */
function runMigrationEntrypoint(): MigrationRun {
  const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");
  const result = spawnSync(process.execPath, [tsxCli, ENTRYPOINT], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      DB_PACKAGE_DIR: resolve(REPO_ROOT, "packages/shared/db"),
      TSX_TSCONFIG_PATH: resolve(REPO_ROOT, "apps/api/tsconfig.json"),
      DATABASE_URL: databaseUrl,
      BETTER_AUTH_URL: "http://localhost",
      BETTER_AUTH_SECRET: DUMMY_AUTH_SECRET,
    },
    encoding: "utf8",
    timeout: TEST_TIMEOUT_MS,
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

function countOccurrences(output: string, needle: string): number {
  return output.split("\n").filter((line) => line.includes(needle)).length;
}

async function readInstanceStateKeys(): Promise<string[]> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ key: string }>(`SELECT "key" FROM "InstanceState"`);
    return rows.map((row) => row.key);
  } finally {
    await client.end();
  }
}

describe("migration en un seul passage jusqu'à la reprise D-06 (G-07-22)", () => {
  it(
    "sur une base vide : sortie 0, trois étapes une fois chacune et dans l'ordre, marqueur écrit",
    async () => {
      // Arrange : base vide du conteneur.

      // Act
      const run = runMigrationEntrypoint();
      const keys = await readInstanceStateKeys();

      // Assert
      expect(run.status, run.output).toBe(0);
      expect(countOccurrences(run.output, STEP_PRISMA), run.output).toBe(1);
      expect(countOccurrences(run.output, STEP_BETTER_AUTH), run.output).toBe(1);
      expect(countOccurrences(run.output, STEP_REPRISE), run.output).toBe(1);
      const prismaAt = run.output.indexOf(STEP_PRISMA);
      const betterAuthAt = run.output.indexOf(STEP_BETTER_AUTH);
      const repriseAt = run.output.indexOf(STEP_REPRISE);
      expect(prismaAt).toBeLessThan(betterAuthAt);
      expect(betterAuthAt).toBeLessThan(repriseAt);
      expect(run.output).not.toContain(FORBIDDEN_SELF_RUN);
      expect(keys).toEqual([GRANDFATHER_MARKER]);
    },
    TEST_TIMEOUT_MS + 10_000,
  );

  it(
    "relancée sur la même base : sortie 0, reprise une fois, marqueur toujours unique, 0 compte marqué",
    async () => {
      // Arrange : la base a déjà été migrée par le test précédent.

      // Act
      const run = runMigrationEntrypoint();
      const keys = await readInstanceStateKeys();

      // Assert
      expect(run.status, run.output).toBe(0);
      expect(countOccurrences(run.output, STEP_REPRISE), run.output).toBe(1);
      expect(run.output).toContain("0 compte(s) marqué(s) vérifié(s)");
      expect(run.output).not.toContain(FORBIDDEN_SELF_RUN);
      expect(keys).toEqual([GRANDFATHER_MARKER]);
    },
    TEST_TIMEOUT_MS + 10_000,
  );
});
