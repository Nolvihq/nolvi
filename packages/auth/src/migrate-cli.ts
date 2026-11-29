import { runBetterAuthMigrations } from "./migrate";

// CLI développeur : cible de `pnpm --filter auth auth:migrate`. Elle s'exécute toujours au chargement.
//
// AUCUN module ne doit importer ce fichier : un bundle (esbuild) qui l'inlinerait lancerait la migration au chargement,
// en parallèle de main(), puis quitterait avant la reprise D-06 des comptes existants (G-07-22).
// La production et `pnpm dev:db` migrent par apps/api/src/migrate-entrypoint.ts.
runBetterAuthMigrations()
  .then(() => {
    console.log("Better Auth migrations applied (organization/member/role + auth tables).");
    process.exit(0);
  })
  .catch((err: unknown) => {
    console.error("Better Auth migration failed:", err);
    process.exit(1);
  });
