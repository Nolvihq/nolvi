import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

// Config vitest du paquet banking : lecteurs, aides et rapprocheur purs, testés par import relatif.
// alias : réplique les paths @nolvi/* de tsconfig.base.json (vitest ne lit pas tsconfig.base.json).
export default defineConfig({
  resolve: {
    alias: {
      "@nolvi/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
      "@nolvi/db": resolve(repoRoot, "packages/shared/db/src/index.ts"),
    },
  },
  test: {
    name: "banking",
    environment: "node",
    include: ["src/**/*.spec.ts"],
    hookTimeout: 120_000,
    testTimeout: 120_000,
  },
});
