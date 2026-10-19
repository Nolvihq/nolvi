import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Helper de test UNIQUE (D-11) : applique le schéma par `prisma migrate deploy` (migrations
// versionnées), comme en prod. Remplace les anciens helpers `db push` copiés dans chaque spec.

const here = dirname(fileURLToPath(import.meta.url));
export const DB_PACKAGE_DIR = resolve(here, "../../packages/shared/db");

// Bin Prisma via `node <bin>` (cross-platform ; évite spawnSync npx.cmd EINVAL Windows).
// Résolution ANCRÉE au package db (qui dépend de prisma) : sous le transform SWC (vitest),
// import.meta.url peut pointer un source d'où prisma n'est pas résoluble.
export function prismaBinPath(): string {
  const require = createRequire(resolve(DB_PACKAGE_DIR, "package.json"));
  return resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
}

export function applyMigrations(databaseUrl: string): void {
  execFileSync(process.execPath, [prismaBinPath(), "migrate", "deploy"], {
    cwd: DB_PACKAGE_DIR,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "inherit",
  });
}
