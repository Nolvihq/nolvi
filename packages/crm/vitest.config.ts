import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

// Config vitest du package crm : sans elle, la spec du contrat de module ne tournait jamais (hors workspace vitest).
// alias : réplique les paths @kessel/* de tsconfig.base.json (vitest ne lit pas tsconfig.base.json).
// DATABASE_URL factice : @kessel/db vérifie DATABASE_URL à l'init du module, aucune connexion n'est ouverte.
export default defineConfig({
  resolve: {
    alias: {
      "@kessel/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
      "@kessel/db": resolve(repoRoot, "packages/shared/db/src/index.ts"),
    },
  },
  test: {
    name: "crm",
    environment: "node",
    include: ["src/**/*.spec.ts"],
    env: {
      DATABASE_URL: "postgresql://stub:stub@localhost:5432/stub",
    },
  },
});
