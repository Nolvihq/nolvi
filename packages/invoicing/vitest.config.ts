import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

// Config vitest du package invoicing. Tests d'INTÉGRATION sur Postgres réel (Testcontainers) — pas de mock DB.
// alias : réplique les paths @kessel/* de tsconfig.base.json (vitest ne lit pas tsconfig.base.json).
//   Les services invoicing importent @kessel/db (forOrg, compteur FOR UPDATE) et @kessel/shared (contrats + TVA).
// hookTimeout élevé : démarrage du conteneur Postgres + prisma migrate deploy (~30-60s la première fois).
export default defineConfig({
  resolve: {
    alias: {
      "@kessel/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
      "@kessel/db": resolve(repoRoot, "packages/shared/db/src/index.ts"),
    },
  },
  test: {
    name: "invoicing",
    environment: "node",
    include: ["src/**/*.spec.ts"],
    hookTimeout: 120_000,
    testTimeout: 120_000,
  },
});
