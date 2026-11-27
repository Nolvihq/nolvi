import { getMigrations } from "better-auth/db/migration";
import { auth } from "./auth";

// Migration programmatique des tables Better Auth (source canonique org).
//
// Pourquoi pas la CLI `@better-auth/cli migrate` : ce package n'est pas publié à la version
// alignée (1.6.18) ; `getMigrations(options)` est l'API programmatique officielle équivalente,
// exposée par `better-auth/db`. Elle crée user/session/account + organization/member/role
// (plugin organization) sur le Postgres ciblé par DATABASE_URL.
//
// ORDRE : migrations Prisma versionnées (migrate deploy, crée `organization`) puis runBetterAuthMigrations() additif.

export async function runBetterAuthMigrations(): Promise<void> {
  // auth.options porte la config résolue (database, plugins) consommée par getMigrations.
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
}

// La CLI vit dans migrate-cli.ts : ce module n'a aucun effet de bord au chargement.
