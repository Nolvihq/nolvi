// Garde de configuration de la migration (G-07-19) et ses briques partagées avec startup-guard.ts.
//
// Ce fichier n'importe volontairement rien de @kessel/shared : migrate-config-guard.ts s'exécute sous tsx
// (scripts/dev-migrate.mjs) avant @kessel/auth, et sous tsx @kessel/shared (sans package.json, donc CJS) ne
// laisse pas lire ses exports nommés depuis un module ESM d'apps/api. Le bundle esbuild n'a pas ce défaut.

import { assertNoPublishedSecrets } from "./published-secrets";

export class StartupConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StartupConfigError";
  }
}

// Code de sortie de migrate.js pour une configuration invalide (G-07-19) : l'entrypoint et dev-migrate s'arrêtent sans
// relance. Il diffère du code 2 (schéma divergent, procédure de restauration) pour que chaque message reste vrai.
// Défini ici et non dans migrate-config-guard.ts, dont l'import exécute la garde. docker-entrypoint.sh et
// scripts/dev-migrate.mjs ne peuvent pas l'importer : ils répètent la valeur littérale, à garder alignée.
export const MIGRATE_CONFIG_EXIT_CODE = 3;

export const INVALID_AUTH_URL =
  "BETTER_AUTH_URL est invalide : renseignez une URL absolue http(s)://... (ex. https://kessel.example.fr).";

// Une valeur renseignée mais illisible ("kessel.example.fr" sans schéma) casserait les liens des emails.
export function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export const MIGRATION_WITHOUT_DATABASE_URL = "DATABASE_URL est absente : impossible de migrer la base.";

const MIGRATION_WITHOUT_AUTH_URL =
  "BETTER_AUTH_URL est absente : la migration démarre Better Auth et son serveur OAuth, qui bâtissent leurs URLs depuis elle. Renseignez l'URL publique de l'instance (https://...).";

// La règle ne dépend pas de NODE_ENV, contrairement à assertStartupConfig : la migration initialise Better Auth
// et son serveur OAuth dans tous les environnements, et un BETTER_AUTH_URL vide y lève « Invalid URL » en dev
// comme en production. Les messages nomment la variable, jamais sa valeur (DATABASE_URL porte des identifiants).
export function assertMigrationConfig(env: Record<string, string | undefined>): void {
  if ((env.DATABASE_URL ?? "").trim() === "") {
    throw new StartupConfigError(MIGRATION_WITHOUT_DATABASE_URL);
  }
  const authUrl = (env.BETTER_AUTH_URL ?? "").trim();
  if (authUrl === "") {
    throw new StartupConfigError(MIGRATION_WITHOUT_AUTH_URL);
  }
  if (!isAbsoluteHttpUrl(authUrl)) {
    throw new StartupConfigError(INVALID_AUTH_URL);
  }
  // D-14 : en production, un secret encore égal à une valeur publiée (.env.example, ci.yml, test-app.ts) arrête
  // migrate.js en code 3 avant tout accès à la base, et l'entrypoint s'arrête sans relance. Production seulement :
  // le dev local, les specs et la CI démarrent avec ces valeurs d'exemple. main.ts refait la vérification.
  if (env.NODE_ENV === "production") {
    assertNoPublishedSecrets(env);
  }
}
