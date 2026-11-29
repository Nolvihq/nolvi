import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATE_CONFIG_EXIT_CODE } from "./config/migration-config";

// Spec de processus de la garde de configuration de migrate-entrypoint.ts (G-07-19) : on lance le vrai
// point d'entrée sous tsx, comme le fait scripts/dev-migrate.mjs, et on lit le code de sortie et la sortie.
// Aucune base n'est requise : la garde sort avant, et une configuration valide échoue vite sur le port 1.

const repoRoot = resolve(__dirname, "../../..");
const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");
const UNREACHABLE_DB = "postgresql://kessel:kessel@127.0.0.1:1/none";
// Secret factice : la configuration valide ne dépend pas du secret éventuellement présent dans l'environnement de la machine.
const DUMMY_AUTH_SECRET = "migrate-entrypoint-spec-secret-0123456789";

function runMigrate(extraEnv: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BETTER_AUTH_URL;
  delete env.NODE_ENV;
  delete env.TSX_TSCONFIG_PATH;
  delete env.DATABASE_URL;
  Object.assign(env, { TSX_TSCONFIG_PATH: resolve(repoRoot, "apps/api/tsconfig.json"), ...extraEnv });
  const result = spawnSync(process.execPath, [tsxCli, "apps/api/src/migrate-entrypoint.ts"], {
    cwd: repoRoot,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, stderr: result.stderr, output: `${result.stdout}\n${result.stderr}` };
}

function expectCleanRefusal(run: ReturnType<typeof runMigrate>, variable: string) {
  expect(run.status).toBe(MIGRATE_CONFIG_EXIT_CODE);
  expect(run.stderr).toContain(variable);
  expect(run.output).not.toMatch(/TypeError|Base URL is not set/);
  expect(run.output).not.toMatch(/^\s+at /m);
}

describe("migrate-entrypoint : garde de configuration (G-07-19)", () => {
  it("sort en 3 en nommant BETTER_AUTH_URL quand elle est absente", () => {
    expectCleanRefusal(runMigrate({ DATABASE_URL: UNREACHABLE_DB }), "BETTER_AUTH_URL");
  }, 90_000);

  it("sort en 3 en nommant BETTER_AUTH_URL quand elle n'est pas une URL absolue", () => {
    expectCleanRefusal(
      runMigrate({ DATABASE_URL: UNREACHABLE_DB, BETTER_AUTH_URL: "kessel.example.fr" }),
      "BETTER_AUTH_URL",
    );
  }, 90_000);

  it("sort en 3 en nommant DATABASE_URL quand elle est absente", () => {
    expectCleanRefusal(runMigrate({ BETTER_AUTH_URL: "http://localhost" }), "DATABASE_URL");
  }, 90_000);

  it("passe la garde avec une configuration valide et échoue sur la connexion à la base injoignable (sortie 1)", () => {
    const run = runMigrate({
      DATABASE_URL: UNREACHABLE_DB,
      BETTER_AUTH_URL: "http://localhost",
      BETTER_AUTH_SECRET: DUMMY_AUTH_SECRET,
    });

    // L'erreur de connexion prouve que l'exécution a atteint l'étape base de données, donc franchi la garde.
    expect(run.status).toBe(1);
    expect(run.output).toContain("Database migration failed");
    expect(run.output).toContain("ECONNREFUSED");
  }, 90_000);
});
