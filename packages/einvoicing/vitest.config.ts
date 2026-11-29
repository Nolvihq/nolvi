import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

// Config vitest du package einvoicing. Les specs sont PURES : port, faux adaptateur et statut dérivé, AUCUNE base, AUCUN réseau.
// alias : réplique le path @kessel/shared de tsconfig.base.json (vitest ne lit pas tsconfig.base.json).
export default defineConfig({
  resolve: {
    alias: {
      "@kessel/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
    },
  },
  test: {
    name: "einvoicing",
    environment: "node",
    include: ["src/**/*.spec.ts"],
  },
});
