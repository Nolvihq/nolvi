#!/bin/sh
set -e

# Entrypoint du conteneur api.
#
# Le schema est applique UNIQUEMENT par migrations versionnees (D-11) :
#   1. node migrate.js -> bootstrap Prisma (migrate deploy ; baseline automatique des instances
#      creees avant les migrations versionnees, D-10) puis migration additive Better Auth.
#      Si la base diverge du schema attendu, migrate.js sort avec le code 2 : le demarrage est
#      refuse immediatement, sans relance (voir UPGRADE.md).
#      Code 3 : configuration invalide (BETTER_AUTH_URL, DATABASE_URL...) : arret immediat, sans relance.
#   2. exec node main.js -> API NestJS.
#
# DATABASE_URL et BETTER_AUTH_SECRET sont fournis par l'environnement (compose .env) — jamais hardcodes.

echo "[entrypoint] 1/2 migrations (prisma + better-auth)"
# prisma est un devDep de @kessel/db confine dans le store .pnpm (pas de symlink top-level sous
# l'isolement strict pnpm). On localise son entree CLI dans le store au boot (pas de chemin code en dur).
PRISMA_BIN=$(find /app/node_modules/.pnpm -path "*/prisma/build/index.js" 2>/dev/null | head -n 1)
if [ -z "$PRISMA_BIN" ]; then
  echo "[entrypoint] ERREUR : binaire prisma introuvable dans /app/node_modules/.pnpm" >&2
  exit 1
fi
export PRISMA_BIN
export DB_PACKAGE_DIR=/app/packages/shared/db
cd /app

# better-auth runMigrations() lance ses CREATE TABLE en PARALLELE (Promise.all). Postgres cree un
# type composite par table : deux CREATE concurrents entrent en collision sur le type partage `user`
# (pg_type_typname_nsp_index) et la batch avorte. Chaque passe est ADDITIVE (le diff better-auth
# saute les tables deja creees) -> on relance jusqu'a convergence (toutes les tables auth presentes).
# Borne a 8 tentatives (les 7 tables auth convergent en <=5 passes en pratique).
migrate_ok=0
for attempt in 1 2 3 4 5 6 7 8; do
  set +e
  node apps/api/dist/migrate.js
  code=$?
  set -e
  if [ "$code" -eq 0 ]; then
    echo "[entrypoint] migrations convergees (tentative $attempt)"
    migrate_ok=1
    break
  fi
  if [ "$code" -eq 2 ]; then
    echo "[entrypoint] ERREUR : schéma divergent, démarrage refusé (voir UPGRADE.md)" >&2
    exit 2
  fi
  # 3 = MIGRATE_CONFIG_EXIT_CODE (apps/api/src/config/migration-config.ts) : le shell ne peut pas l'importer.
  if [ "$code" -eq 3 ]; then
    echo "[entrypoint] ERREUR : configuration invalide (variable nommée ci-dessus), démarrage refusé sans relance" >&2
    exit 3
  fi
  echo "[entrypoint] passe additive $attempt incomplete (collision type parallele), relance..."
done
if [ "$migrate_ok" != "1" ]; then
  echo "[entrypoint] ERREUR : migrations non convergees en 8 passes" >&2
  exit 1
fi

echo "[entrypoint] 2/2 start NestJS api"
exec node apps/api/dist/main.js
