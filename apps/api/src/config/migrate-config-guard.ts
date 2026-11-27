import { assertMigrationConfig, StartupConfigError } from "./migration-config";

// Garde de configuration de migrate.js (G-07-19). Ce module doit être le PREMIER import de
// migrate-entrypoint.ts : @kessel/auth bâtit Better Auth et son plugin OAuth dès son import, et sans
// BETTER_AUTH_URL ce plugin lève « Invalid URL » dans un rejet asynchrone que main() ne rattrape pas
// (sortie 1, pile d'erreur, 8 relances de l'entrypoint). ESM évalue les imports dans l'ordre, et esbuild
// le conserve dans le bundle : la vérification passe donc avant l'import de @kessel/auth.
//
// Code 3 : configuration invalide, l'entrypoint et dev-migrate s'arrêtent sans relance. Il diffère du
// code 2 (schéma divergent, procédure de restauration) pour que chaque message reste vrai.
export const MIGRATE_CONFIG_EXIT_CODE = 3;

try {
  assertMigrationConfig(process.env);
} catch (err) {
  if (!(err instanceof StartupConfigError)) throw err;
  console.error(err.message);
  process.exit(MIGRATE_CONFIG_EXIT_CODE);
}
