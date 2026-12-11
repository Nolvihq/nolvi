import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import swc from "unplugin-swc";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

// Config vitest de l'app api. Tests e2e/intégration sur Postgres réel (Testcontainers) — pas de mock.
// hookTimeout élevé : démarrage conteneur Postgres + migrations Better Auth + prisma migrate deploy (~30-90s).
// Tests séquentiels (un seul worker) : chaque spec démarre son propre conteneur ; pas de partage d'état.
// Vitest 4 a supprimé poolOptions.forks.singleFork : maxWorkers: 1 garde l'exécution séquentielle.
// alias : réplique les paths @nolvi/* de tsconfig.base.json pour que vitest résolve les packages.
//
// SWC (unplugin-swc) remplace le transform esbuild par défaut de vitest : esbuild N'ÉMET PAS
// design:paramtypes (emitDecoratorMetadata non supporté) -> sans lui, le DI NestJS et le ValidationPipe
// (qui lisent le type réflexif des params) seraient cassés. SWC émet la métadonnée -> validation DTO réelle.
export default defineConfig({
  plugins: [swc.vite()],
  resolve: {
    alias: {
      "@nolvi/auth": resolve(repoRoot, "packages/auth/src/index.ts"),
      "@nolvi/db": resolve(repoRoot, "packages/shared/db/src/index.ts"),
      "@nolvi/crm": resolve(repoRoot, "packages/crm/src/index.ts"),
      "@nolvi/payments": resolve(repoRoot, "packages/payments/src/index.ts"),
      "@nolvi/proposals": resolve(repoRoot, "packages/proposals/src/index.ts"),
      "@nolvi/projects": resolve(repoRoot, "packages/projects/src/index.ts"),
      "@nolvi/timetrack": resolve(repoRoot, "packages/timetrack/src/index.ts"),
      "@nolvi/banking": resolve(repoRoot, "packages/banking/src/index.ts"),
      "@nolvi/invoicing": resolve(repoRoot, "packages/invoicing/src/index.ts"),
      "@nolvi/ai": resolve(repoRoot, "packages/ai/src/index.ts"),
      "@nolvi/einvoicing": resolve(repoRoot, "packages/einvoicing/src/index.ts"),
      "@nolvi/edition": resolve(repoRoot, "packages/edition/src/index.ts"),
      "@nolvi/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
    },
  },
  test: {
    name: "api",
    environment: "node",
    include: ["src/**/*.{spec,e2e-spec}.ts"],
    hookTimeout: 180_000,
    testTimeout: 180_000,
    pool: "forks",
    maxWorkers: 1,
  },
});
