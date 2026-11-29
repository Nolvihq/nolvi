import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

// Config vitest du package auth : tests unitaires purs (porte d'inscription, code d'installation).
// Les parcours sur Postgres réel vivent dans apps/api/src/signup.
// alias : réplique le path @nolvi/shared de tsconfig.base.json (vitest ne lit pas tsconfig.base.json).
export default defineConfig({
  resolve: {
    alias: {
      "@nolvi/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
    },
  },
  test: {
    name: "auth",
    environment: "node",
    include: ["src/**/*.spec.ts"],
  },
});
