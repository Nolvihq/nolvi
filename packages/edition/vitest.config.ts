import { defineConfig } from "vitest/config";

// Config vitest du package edition. Les specs sont PURES : `node:crypto` seul, AUCUNE base, AUCUN réseau, AUCUN alias
// (le package n'importe aucun `@nolvi/*`). Le glob racine packages/*/vitest.config.ts le déclare comme projet `edition`.
export default defineConfig({
  test: {
    name: "edition",
    environment: "node",
    include: ["src/**/*.spec.ts"],
  },
});
