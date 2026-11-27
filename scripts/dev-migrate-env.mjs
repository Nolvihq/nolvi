import { resolve } from "node:path";

/**
 * Environnement du processus tsx qui lance la migration de dev (apps/api/src/migrate-entrypoint.ts).
 *
 * La racine n'a pas de tsconfig.json : sans TSX_TSCONFIG_PATH, tsx n'applique aucun chemin @kessel/*, et packages/auth
 * importe @kessel/shared, qui n'a pas de package.json (G-07-1, RC-B). apps/api/tsconfig.json étend tsconfig.base.json
 * et ses paths. Partagé par scripts/dev-migrate.mjs et tests/dev-migrate-tsx.spec.ts.
 *
 * @param {{ repoRoot: string, dbDir: string, baseEnv: NodeJS.ProcessEnv }} options
 * @returns {NodeJS.ProcessEnv} nouvel objet ; baseEnv n'est pas modifié
 */
export function migrateTsxEnv({ repoRoot, dbDir, baseEnv }) {
  return {
    ...baseEnv,
    DB_PACKAGE_DIR: dbDir,
    TSX_TSCONFIG_PATH: resolve(repoRoot, "apps/api/tsconfig.json"),
  };
}
