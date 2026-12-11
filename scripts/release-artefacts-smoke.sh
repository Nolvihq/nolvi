#!/usr/bin/env bash
set -euo pipefail

# Smoke des artefacts de release sans Docker : contrôle de structure, puis démarrage de l'API sur Debian 12.
#
#   bash scripts/release-artefacts-smoke.sh <X.Y.Z> <dossier> [--no-boot] [composant...]
#
# 1. Toujours : node scripts/release-artefacts-check.mjs check (SHA256SUMS, règles de contenu, planchers de taille).
# 2. Si api est demandé (ou aucun composant) et sans --no-boot : l'archive de l'API est extraite dans une image
#    node bookworm-slim (Debian 12, Node 24, mêmes paquets d'exécution que apps/api/Dockerfile) reliée à un
#    PostgreSQL 16, puis lancée avec ./start.sh. Comme dans docs/self-hosting.md : extraction en root avec
#    --no-same-owner, fichiers à root, API lancée par un utilisateur sans privilège (node, uid 1000, HOME inscriptible
#    pour Chromium) qui ne peut pas écrire dans l'arbre. Sondes : migrations convergées, ligne du code d'installation,
#    GET /health 200 deux fois, import de dist/cli.js. Aucun port n'est publié sur l'hôte.
#
# Secrets : node scripts/init-env.mjs écrit un environnement aux secrets aléatoires dans un dossier mktemp hors du
# dépôt et hors du dossier des artefacts ; il n'est jamais affiché, ses valeurs ne passent jamais par une ligne de
# commande. Tout est supprimé à la sortie (conteneurs, réseau, dossier), sauf KEEP_UP=1.

cd "$(dirname "$0")/.."

export MSYS_NO_PATHCONV=1

log() { echo "[release-artefacts-smoke] $*"; }
fail() {
  echo "[release-artefacts-smoke] ECHEC : $*" >&2
  exit 1
}

host_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

# Littéraux liés par tests/release-artefacts.spec.ts à apps/api/Dockerfile et docker-compose.release.yml.
BOOT_IMAGE="node:24-bookworm-slim"
POSTGRES_IMAGE="postgres:16"
PROBE_TRIES=90
PROBE_DELAY_S=2
API_PORT=3000
INSTALL_ROOT="/opt/nolvi"
# Utilisateur de l'image node, avec un HOME inscriptible : il lance l'API, root possède l'arbre installé.
RUN_USER="node"
# Copie de l'environnement lisible par RUN_USER (le dossier monté appartient à l'utilisateur de l'hôte, en 700).
RUN_ENV="/tmp/api.env"
# Variables de l'environnement généré dont la valeur est masquée dans le log de la CI (secrets et URL avec mot de
# passe) ; les autres (URL publiques, chemins, modes) restent lisibles. MINIO_ACCESS_KEY est un nom d'utilisateur
# (« nolvi ») : le masquer remplacerait chaque « nolvi » du log, noms d'images compris.
SECRET_KEY_PATTERN='(PASSWORD|SECRET|PASSPHRASE|SECRET_KEY|ENCRYPTION_KEY|PRIVATE_KEY|API_KEY|TOKEN|_KEYS|DATABASE_URL)$'
ALL_COMPONENTS=(api web portal facturx)

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "[release-artefacts-smoke] usage : bash scripts/release-artefacts-smoke.sh <X.Y.Z> <dossier> [--no-boot] [composant...] (version reçue : '${version}')" >&2
  exit 1
fi
dir_arg="${2:-}"
[ -n "$dir_arg" ] || fail "dossier des artefacts absent"
[ -d "$dir_arg" ] || fail "dossier des artefacts introuvable : ${dir_arg}"
shift 2

boot=true
components=()
for arg in "$@"; do
  case "$arg" in
    --no-boot) boot=false ;;
    *)
      case " ${ALL_COMPONENTS[*]} " in
        *" ${arg} "*) components+=("$arg") ;;
        *) fail "argument inconnu : ${arg}" ;;
      esac
      ;;
  esac
done
artefact_dir="$(cd "$dir_arg" && pwd)"

log "contrôle de structure de ${artefact_dir}"
node scripts/release-artefacts-check.mjs check "$version" "$(host_path "$artefact_dir")" ${components[@]+"${components[@]}"}

wants_api=false
if [ "${#components[@]}" -eq 0 ]; then
  wants_api=true
else
  for component in "${components[@]}"; do
    if [ "$component" = "api" ]; then wants_api=true; fi
  done
fi

summary="${components[*]:-${ALL_COMPONENTS[*]}}"
if [ "$wants_api" != "true" ] || [ "$boot" != "true" ]; then
  log "SUCCESS ${version} ${summary} (structure seulement)"
  exit 0
fi

# ---- Démarrage de l'API sur Debian 12 ----
tmp="$(mktemp -d)"
tmp_host="$(host_path "$tmp")"
artefact_host="$(host_path "$artefact_dir")"
suffix="$$-$(date +%s)"
network="nolvi-artefacts-smoke-${suffix}"
pg_container="nolvi-artefacts-pg-${suffix}"
boot_container="nolvi-artefacts-boot-${suffix}"
env_file="${tmp}/smoke.env"

cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    echo "----- dernières lignes de /tmp/api.log -----" >&2
    docker exec "$boot_container" tail -n 50 /tmp/api.log >&2 2>/dev/null || true
  fi
  if [ "${KEEP_UP:-0}" != "1" ]; then
    docker rm -f "$boot_container" "$pg_container" >/dev/null 2>&1 || true
    docker network rm "$network" >/dev/null 2>&1 || true
    rm -rf "$tmp"
  fi
  exit "$status"
}
trap cleanup EXIT

node scripts/init-env.mjs --out "$env_file" \
  --set "BETTER_AUTH_URL=http://localhost:3000" \
  --set "APP_ORIGIN=http://localhost:3000" \
  --set "PORTAL_APP_URL=http://localhost:5174" \
  --set "SIGNUP_MODE=closed" \
  --set "STRIPE_SECRET_KEY=sk_test_not_for_prod" >/dev/null

# Sous GitHub Actions, les secrets générés sont masqués avant toute sortie : en cas d'échec, les dernières lignes du
# journal de l'API passent dans le log public de la CI.
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  (
    set -a
    . "$env_file"
    set +a
    for key in $(grep -oE '^[A-Z_][A-Z0-9_]*=' "$env_file" | tr -d '=' | grep -E "$SECRET_KEY_PATTERN" || true); do
      value="${!key:-}"
      # ::add-mask:: ne masque que la première ligne : une valeur sur plusieurs lignes est masquée ligne par ligne.
      while IFS= read -r line; do
        if [ -n "$line" ]; then printf '::add-mask::%s\n' "$line"; fi
      done <<<"$value"
    done
  )
fi

docker network create "$network" >/dev/null

# Les identifiants PostgreSQL passent par leur nom depuis un sous-shell qui source l'environnement : aucune valeur
# sur une ligne de commande ni dans la sortie.
log "démarrage de ${POSTGRES_IMAGE}"
(
  set -a
  . "$env_file"
  set +a
  docker run -d --name "$pg_container" --network "$network" --network-alias postgres \
    -e POSTGRES_USER -e POSTGRES_PASSWORD -e POSTGRES_DB "$POSTGRES_IMAGE" >/dev/null
)

pg_ready=false
for i in $(seq 1 "$PROBE_TRIES"); do
  if docker exec "$pg_container" sh -c 'pg_isready -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; then
    log "postgres prêt (${i}/${PROBE_TRIES})"
    pg_ready=true
    break
  fi
  sleep "$PROBE_DELAY_S"
done
[ "$pg_ready" = "true" ] || fail "postgres ne répond pas après ${PROBE_TRIES} essais"

log "démarrage de ${BOOT_IMAGE}"
docker run -d --name "$boot_container" --network "$network" \
  -v "${artefact_host}:/artefacts:ro" -v "${tmp_host}:/smoke-env:ro" \
  "$BOOT_IMAGE" sleep infinity >/dev/null

# Mêmes paquets d'exécution que le stage runtime de apps/api/Dockerfile (chromium pour le PDF).
log "installation de chromium, fonts-liberation, ca-certificates"
docker exec -e DEBIAN_FRONTEND=noninteractive "$boot_container" bash -c \
  'apt-get update >/dev/null && apt-get install -y --no-install-recommends chromium fonts-liberation ca-certificates >/dev/null'

debian_version="$(docker exec "$boot_container" cat /etc/debian_version)"
node_version="$(docker exec "$boot_container" node --version)"
log "debian ${debian_version}, node ${node_version}"
case "$debian_version" in
  12*) ;;
  *) fail "Debian 12 attendu, vu ${debian_version}" ;;
esac
case "$node_version" in
  v24*) ;;
  *) fail "Node 24 attendu, vu ${node_version}" ;;
esac

file="$(node scripts/release-artefacts-check.mjs name api "$version")"
top="${INSTALL_ROOT}/nolvi-api-${version}"
docker exec -e ARTEFACT_FILE="$file" -e INSTALL_ROOT="$INSTALL_ROOT" "$boot_container" bash -c \
  'mkdir -p "$INSTALL_ROOT" && tar -xzf "/artefacts/$ARTEFACT_FILE" --no-same-owner -C "$INSTALL_ROOT"'

owners="$(docker exec -e TOP="$top" "$boot_container" sh -c 'find "$TOP" ! -user root | wc -l')"
[ "$owners" = "0" ] || fail "${owners} chemin(s) de ${top} n'appartiennent pas à root après extraction"
docker exec -u "$RUN_USER" -e TOP="$top" "$boot_container" sh -c '! touch "$TOP/.probe" 2>/dev/null' ||
  fail "${RUN_USER} peut écrire dans ${top}"
log "arbre à root, non inscriptible par ${RUN_USER}"

docker exec -e RUN_USER="$RUN_USER" -e RUN_ENV="$RUN_ENV" "$boot_container" sh -c \
  'install -m 600 -o "$RUN_USER" -g "$RUN_USER" /smoke-env/smoke.env "$RUN_ENV"'

# Valeurs que le compose fige pour l'api ; aucun MinIO ne tourne (StorageService le tolère au démarrage) et
# FACTURX_URL reste absent (l'API avertit seulement). start.sh est lancé comme exécutable : cela prouve le bit x.
log "lancement de ${top}/start.sh par ${RUN_USER}"
docker exec -d -u "$RUN_USER" -e START_SH="${top}/start.sh" -e API_PORT="$API_PORT" -e RUN_ENV="$RUN_ENV" \
  "$boot_container" bash -c '
  set -a
  . "$RUN_ENV"
  set +a
  export PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
  export PORT="$API_PORT"
  export MINIO_ENDPOINT=127.0.0.1 MINIO_PORT=9000 MINIO_USE_SSL=false
  exec "$START_SH" >/tmp/api.log 2>&1
'

api_log() { docker exec "$boot_container" cat /tmp/api.log 2>/dev/null || true; }

converged=false
for i in $(seq 1 "$PROBE_TRIES"); do
  logs="$(api_log)"
  if [[ "$logs" == *"[start] ERREUR"* ]]; then
    fail "le lanceur a signalé une erreur : $(grep -m1 '\[start\] ERREUR' <<<"$logs")"
  fi
  if [[ "$logs" == *"[start] migrations convergees"* && "$logs" == *"Code d'installation"* ]]; then
    log "migrations convergées et code d'installation affiché (${i}/${PROBE_TRIES})"
    converged=true
    break
  fi
  sleep "$PROBE_DELAY_S"
done
[ "$converged" = "true" ] || fail "ni migrations convergées ni code d'installation après ${PROBE_TRIES} essais"

health() {
  docker exec -e HEALTH_URL="http://127.0.0.1:${API_PORT}/health" "$boot_container" node -e \
    'fetch(process.env.HEALTH_URL).then((r) => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1))' \
    >/dev/null 2>&1
}

healthy=false
for i in $(seq 1 "$PROBE_TRIES"); do
  if health; then
    healthy=true
    log "GET /health 200 (${i}/${PROBE_TRIES})"
    break
  fi
  sleep "$PROBE_DELAY_S"
done
[ "$healthy" = "true" ] || fail "GET /health sans réponse 200 après ${PROBE_TRIES} essais"
sleep "$PROBE_DELAY_S"
health || fail "GET /health : deuxième sonde sans réponse 200"
log "GET /health 200 une seconde fois"

# dist/cli.js : ses imports statiques doivent se résoudre (la commande ne s'exécute que lancée par son nom).
docker exec -e CLI_PATH="${top}/dist/cli.js" "$boot_container" \
  node --input-type=module -e 'await import(process.env.CLI_PATH)' >/dev/null ||
  fail "dist/cli.js ne se charge pas"
log "dist/cli.js se charge"

log "SUCCESS ${version} ${summary}"
