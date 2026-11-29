import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { migrateTsxEnv } from "../scripts/dev-migrate-env.mjs";

// Barrière de régression de la migration de dev (G-07-18, WR-03 ; G-07-1, RC-B). scripts/dev-migrate.mjs lance tsx
// avec l'environnement de migrateTsxEnv ; ce test lance tsx avec exactement le même environnement sur une sonde qui
// importe @kessel/shared, directement et via packages/auth. Aucune base, aucun réseau.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = "tests/support/dev-migrate-probe.ts";
const PROBE_MARKER = "dev-migrate-probe-ok";
const SPAWN_TIMEOUT_MS = 60_000;

function baseEnvWithoutTsconfigPath(): NodeJS.ProcessEnv {
  const { TSX_TSCONFIG_PATH: _ignored, ...rest } = process.env;
  return rest;
}

describe("migrateTsxEnv", () => {
  it("ajoute DB_PACKAGE_DIR et TSX_TSCONFIG_PATH sans modifier l'environnement de base", () => {
    // Arrange
    const baseEnv = { PATH: "/bin" };

    // Act
    const env = migrateTsxEnv({ repoRoot: "/repo", dbDir: "/repo/packages/shared/db", baseEnv });

    // Assert
    expect(env.PATH).toBe("/bin");
    expect(env.DB_PACKAGE_DIR).toBe("/repo/packages/shared/db");
    expect(env.TSX_TSCONFIG_PATH).toBe(resolve("/repo", "apps/api/tsconfig.json"));
    expect(baseEnv).toEqual({ PATH: "/bin" });
  });

  it("pointe TSX_TSCONFIG_PATH vers un fichier existant du dépôt", () => {
    // Act
    const env = migrateTsxEnv({ repoRoot: ROOT, dbDir: resolve(ROOT, "packages/shared/db"), baseEnv: {} });

    // Assert
    expect(existsSync(env.TSX_TSCONFIG_PATH as string)).toBe(true);
  });

  it(
    "laisse tsx charger la chaîne @kessel/shared de packages/auth avec l'environnement du script",
    () => {
      // Arrange
      const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");
      const env = migrateTsxEnv({
        repoRoot: ROOT,
        dbDir: resolve(ROOT, "packages/shared/db"),
        baseEnv: baseEnvWithoutTsconfigPath(),
      });

      // Act
      const result = spawnSync(process.execPath, [tsxCli, PROBE], {
        cwd: ROOT,
        env,
        encoding: "utf8",
        timeout: SPAWN_TIMEOUT_MS,
      });

      // Assert
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(result.stdout).toContain(PROBE_MARKER);
    },
    SPAWN_TIMEOUT_MS + 10_000,
  );
});
