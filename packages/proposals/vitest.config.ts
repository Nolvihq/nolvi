import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

// Config vitest du package proposals. Les specs sont PURES (decimal.js, pas de DB) — rapides.
// alias : réplique le path @kessel/shared de tsconfig.base.json (vitest ne lit pas tsconfig.base.json).
//   money.ts délègue à computeVatTotals (D-GAP-04) -> import runtime de @kessel/shared.
export default defineConfig({
  resolve: {
    alias: {
      "@kessel/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
    },
  },
  test: {
    name: "proposals",
    environment: "node",
    include: ["src/**/*.spec.ts"],
  },
});
