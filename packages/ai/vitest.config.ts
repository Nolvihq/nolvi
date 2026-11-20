import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

// Config vitest du package ai. Les specs (prompt.spec.ts, body-doc.spec.ts) sont PURES :
// assemblage de prompt + assemblage ProseMirror déterministe, AUCUN appel LLM, AUCUNE DB. Rapides.
// La frontière LLM (ProposalGenerator) est fakée ; l'impl Anthropic n'est exercée qu'en e2e (Plan 02)
// et par anthropic-proposal-generator.spec.ts avec un client Anthropic remplacé par un double.
// alias : réplique le path @kessel/shared de tsconfig.base.json (vitest ne lit pas tsconfig.base.json).
export default defineConfig({
  resolve: {
    alias: {
      "@kessel/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
    },
  },
  test: {
    name: "ai",
    environment: "node",
    include: ["src/**/*.spec.ts"],
  },
});
