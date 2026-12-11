#!/bin/sh
set -e

# Lanceur natif de l'API Nolvi, livré comme start.sh à la racine du tarball nolvi-api-<version>-linux-x64.tar.gz.
#
# Même comportement que apps/api/docker-entrypoint.sh (l'image Docker garde son propre entrypoint, la parité des
# deux est gardée par tests/release-artefacts.spec.ts) : migrations avec la même relance, puis démarrage de l'API.
#   code 2 : schéma divergent, démarrage refusé sans relance (voir UPGRADE.md) ;
#   code 3 : configuration invalide, arrêt immédiat sans relance.
#
# L'environnement (DATABASE_URL, BETTER_AUTH_SECRET, MINIO_*, PUPPETEER_EXECUTABLE_PATH...) vient de l'opérateur ou de
# systemd : le lanceur ne lit aucun fichier d'environnement. NODE_ENV vaut production par défaut (l'image le fixe, et
# l'API refuse alors les secrets publiés).

root=$(cd "$(dirname "$0")" && pwd -P)

# Pause entre deux passes : une base qui démarre ou un incident passager ne consomme pas les 8 passes d'un coup.
MIGRATE_RETRY_DELAY_S=2

NODE_ENV="${NODE_ENV:-production}"
export NODE_ENV

# realpath obligatoire : depuis le lien symbolique node_modules/@nolvi/db, la CLI prisma ne se résout pas (migrate.js
# la résout depuis DB_PACKAGE_DIR, comme resolvePrismaBin). PRISMA_BIN n'est pas posé : l'opérateur peut le faire.
db_dir=$(realpath "$root/node_modules/@nolvi/db") || {
  echo "[start] ERREUR : paquet @nolvi/db introuvable sous $root/node_modules, tarball incomplet" >&2
  exit 1
}
export DB_PACKAGE_DIR="$db_dir"
cd "$root"

echo "[start] 1/2 migrations (prisma + better-auth)"

# better-auth runMigrations() lance ses CREATE TABLE en parallèle : deux CREATE concurrents peuvent entrer en collision
# sur le type composite `user` et la passe avorte. Chaque passe est additive : on relance jusqu'à convergence, bornée
# à 8 tentatives (comme l'entrypoint de l'image).
migrate_ok=0
for attempt in 1 2 3 4 5 6 7 8; do
  set +e
  node "$root/dist/migrate.js"
  code=$?
  set -e
  if [ "$code" -eq 0 ]; then
    echo "[start] migrations convergees (tentative $attempt)"
    migrate_ok=1
    break
  fi
  if [ "$code" -eq 2 ]; then
    echo "[start] ERREUR : schéma divergent, démarrage refusé (voir UPGRADE.md)" >&2
    exit 2
  fi
  # 3 = MIGRATE_CONFIG_EXIT_CODE (apps/api/src/config/migration-config.ts) : le shell ne peut pas l'importer.
  if [ "$code" -eq 3 ]; then
    echo "[start] ERREUR : configuration invalide (variable nommée ci-dessus), démarrage refusé sans relance" >&2
    exit 3
  fi
  # Autre code : collision des CREATE parallèles de better-auth, mais aussi base injoignable, mémoire (137)...
  echo "[start] passe $attempt incomplete (code $code), relance dans ${MIGRATE_RETRY_DELAY_S} s..."
  if [ "$attempt" -lt 8 ]; then sleep "$MIGRATE_RETRY_DELAY_S"; fi
done
if [ "$migrate_ok" != "1" ]; then
  echo "[start] ERREUR : migrations non convergees en 8 passes" >&2
  exit 1
fi

echo "[start] 2/2 start NestJS api"
exec node "$root/dist/main.js"
