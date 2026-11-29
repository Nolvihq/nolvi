// Garde de configuration : doit rester le premier import (elle sort avant que @kessel/auth ne bâtisse Better Auth).
import "./config/migrate-config-guard";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { Client } from "pg";
import { runBetterAuthMigrations, closeAuthPool, grandfatherExistingUsers } from "@kessel/auth";
import { MIGRATE_CONFIG_EXIT_CODE, MIGRATION_WITHOUT_DATABASE_URL, StartupConfigError } from "./config/migration-config";
import { BaselineDivergenceError, bootstrapDatabase } from "./db-bootstrap";

// Entrypoint de migration du conteneur api.
//
// 1. Bootstrap Prisma : `migrate deploy`, avec baseline sécurisée des instances héritées (D-10).
// 2. Migrations Better Auth (ADDITIVES : user/session/account/member/invitation/verification).
// 3. Reprise unique D-06 : les comptes antérieurs sont marqués email vérifié (marqueur InstanceState).
// L'ordre n'est plus contraint : `migrate deploy` ne supprime jamais une table inconnue.
//
// Idempotent : relançable à chaque boot. Codes de sortie : 0 ok, 1 erreur relançable (collision de types
// Better Auth), 2 divergence de schéma, 3 configuration invalide (garde migrate-config-guard) : pour 2 et 3,
// le shell ne doit pas relancer.

function resolvePrismaBin(dbPackageDir: string): string {
  if (process.env.PRISMA_BIN) return process.env.PRISMA_BIN;
  const requireFromDb = createRequire(resolve(dbPackageDir, "package.json"));
  return resolve(dirname(requireFromDb.resolve("prisma/package.json")), "build", "index.js");
}

async function main(): Promise<void> {
  // migrate-config-guard sort déjà en 3 sans DATABASE_URL ; ce contrôle local garde le même résultat si l'ordre des
  // imports change un jour (un trieur d'imports, un déplacement) au lieu d'une chaîne de connexion undefined.
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new StartupConfigError(MIGRATION_WITHOUT_DATABASE_URL);
  const dbPackageDir = process.env.DB_PACKAGE_DIR ?? resolve(process.cwd(), "packages/shared/db");
  const { state } = await bootstrapDatabase({
    databaseUrl,
    dbPackageDir,
    prismaBin: resolvePrismaBin(dbPackageDir),
    log: (msg) => console.log(msg),
  });
  console.log(`Prisma migrations appliquées (état initial : ${state}).`);

  await runBetterAuthMigrations();
  await closeAuthPool();
  console.log("Better Auth migrations applied (auth tables additives).");

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const grandfathered = await grandfatherExistingUsers(client);
    console.log(`Reprise des comptes existants : ${grandfathered} compte(s) marqué(s) vérifié(s).`);
  } finally {
    await client.end();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    if (err instanceof StartupConfigError) {
      console.error(err.message);
      process.exit(MIGRATE_CONFIG_EXIT_CODE);
    }
    if (err instanceof BaselineDivergenceError) {
      console.error(err.message);
      process.exit(2);
    }
    console.error("Database migration failed:", err);
    process.exit(1);
  });
