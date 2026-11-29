#!/usr/bin/env bash
set -euo pipefail

# Démarrage à froid des images de release avec docker-compose.release.yml, puis sondes (D-03, D-17).
#
#   bash scripts/release-smoke.sh <version> [service...]
#
# Projet compose kessel-smoke, images ghcr.io/assinscreedfc/kessel-<service>:<version> déjà présentes en local :
# les images Kessel ne sont jamais tirées ni construites (--no-build --pull never) ; seules les images amont
# (postgres, redis, minio, caddy) sont tirées. Sans service : toute la pile. Tout est supprimé à la sortie
# (down -v et dossier temporaire), sauf KEEP_UP=1.
#
# Secrets : node scripts/init-env.mjs écrit un fichier d'environnement aux secrets aléatoires dans un dossier
# mktemp hors du dépôt (l'image api refuse les valeurs publiées en production, D-14). Le fichier n'est jamais affiché.
# Ports hôte de Caddy : SMOKE_HTTP_PORT (18080), SMOKE_HTTPS_PORT (18443), SMOKE_PORTAL_PORT (18174), pour ne pas
# entrer en conflit avec une pile de dev sur 80, 443 ou 5174.
#
# Sondes : api (migrations convergées, /api/health via Caddy, code d'installation, aucun redémarrage), web (/ via
# Caddy), portal (origine du portail, /portal/me répondu par l'api), facturx (/health dans le conteneur). Chaque
# conteneur Kessel sondé doit tourner sur l'image exacte de la version.

cd "$(dirname "$0")/.."

# Git Bash : pas de conversion automatique des chemins de conteneur (/data, /etc/...) ; les chemins hôte passés
# à docker sont convertis explicitement en chemins Windows (cygpath -m) quand cygpath existe.
export MSYS_NO_PATHCONV=1

log() { echo "[release-smoke] $*"; }

host_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

COMPOSE_FILE_NAME="docker-compose.release.yml"
IMAGE_PREFIX="ghcr.io/assinscreedfc/kessel-"
KESSEL_SERVICES=(facturx portal web api)
UPSTREAM_SERVICES=(postgres redis minio caddy)
PROBE_TRIES=60
PROBE_DELAY_S=2
HTTP_PORT="${SMOKE_HTTP_PORT:-18080}"
HTTPS_PORT="${SMOKE_HTTPS_PORT:-18443}"
PORTAL_PORT="${SMOKE_PORTAL_PORT:-18174}"
CONVERGED_LINE="[entrypoint] migrations convergees"

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "[release-smoke] usage : bash scripts/release-smoke.sh <X.Y.Z> [service...] (version reçue : '${version}')" >&2
  exit 1
fi
shift

repo_dir="$(host_path "$(pwd)")"
compose_file="${repo_dir}/${COMPOSE_FILE_NAME}"

services=("$@")
if [ "${#services[@]}" -eq 0 ]; then
  mapfile -t services < <(docker compose -f "$compose_file" config --services 2>/dev/null)
fi

in_list() {
  local needle="$1"
  shift
  case " $* " in
    *" ${needle} "*) return 0 ;;
    *) return 1 ;;
  esac
}

# Les sondes api, web et portal passent par Caddy, et caddy dépend de api, web et portal : la pile démarrée les
# contient alors tous, avec les dépendances de l'api.
started=("${services[@]}")
for service in api web portal; do
  if in_list "$service" "${services[@]}" && ! in_list caddy "${started[@]}"; then
    started+=(caddy)
  fi
done
if in_list caddy "${started[@]}"; then
  for service in api web portal postgres redis minio; do
    in_list "$service" "${started[@]}" || started+=("$service")
  done
fi

# Dossier temporaire hors du dépôt : fichier d'environnement, puis sauvegardes de l'exercice opérateur.
tmp="$(host_path "$(mktemp -d)")"
ENV_FILE="${tmp}/smoke.env"
case "${compose_file}${ENV_FILE}" in
  *[[:space:]]*)
    echo "[release-smoke] ECHEC : chemin avec espace refusé (${compose_file} ou ${ENV_FILE})" >&2
    rm -rf "$tmp"
    exit 1
    ;;
esac

# Invocation compose unique, réutilisée par pull, up, ps, exec, logs et down (un `ps` nu prendrait docker-compose.yml).
compose=(docker compose -p kessel-smoke -f "$compose_file" --env-file "$ENV_FILE")

cleanup() {
  local status=$?
  if [ "${KEEP_UP:-0}" != "1" ]; then
    "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$tmp"
  fi
  exit "$status"
}
trap cleanup EXIT

node scripts/init-env.mjs --out "$ENV_FILE" \
  --set "KESSEL_IMAGE_TAG=${version}" \
  --set "CADDY_HTTP_PORT=${HTTP_PORT}" \
  --set "CADDY_HTTPS_PORT=${HTTPS_PORT}" \
  --set "CADDY_PORTAL_PORT=${PORTAL_PORT}" \
  --set "BETTER_AUTH_URL=http://localhost:${HTTP_PORT}" \
  --set "APP_ORIGIN=http://localhost:${HTTP_PORT}" \
  --set "PORTAL_APP_URL=http://localhost:${PORTAL_PORT}" \
  --set "SIGNUP_MODE=closed" \
  --set "STRIPE_SECRET_KEY=sk_test_not_for_prod" >/dev/null

# Image locale manquante = échec immédiat, avant tout démarrage.
for service in "${started[@]}"; do
  in_list "$service" "${KESSEL_SERVICES[@]}" || continue
  image="${IMAGE_PREFIX}${service}:${version}"
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    echo "[release-smoke] ECHEC : image absente en local : ${image}" >&2
    exit 1
  fi
done

# Seules les images amont sont tirées ; une liste vide tirerait aussi les images Kessel, d'où la garde.
to_pull=()
for service in "${started[@]}"; do
  in_list "$service" "${UPSTREAM_SERVICES[@]}" && to_pull+=("$service")
done
if [ "${#to_pull[@]}" -gt 0 ]; then
  log "pull des images amont : ${to_pull[*]}"
  "${compose[@]}" pull --quiet "${to_pull[@]}"
fi

log "démarrage à froid : ${started[*]} (tag ${version}, ports ${HTTP_PORT}, ${HTTPS_PORT}, ${PORTAL_PORT})"
"${compose[@]}" up -d --no-build --pull never "${started[@]}"

dump_and_fail() {
  local service="$1" reason="$2"
  echo "[release-smoke] ECHEC : ${service} : ${reason}" >&2
  echo "----- docker compose ps -----" >&2
  "${compose[@]}" ps -a >&2 || true
  echo "----- logs ${service} -----" >&2
  "${compose[@]}" logs --tail=50 "$service" >&2 || true
  exit 1
}

# Le conteneur doit tourner sur l'image exacte du tag attendu, pas sur une image locale homonyme.
check_running_image() {
  local service="$1" tag="${2:-$version}"
  local expected="${IMAGE_PREFIX}${service}:${tag}" line
  line="$("${compose[@]}" ps --status running --format '{{.Service}} {{.Image}}' | grep "^${service} " || true)"
  if [ "$line" != "${service} ${expected}" ]; then
    dump_and_fail "$service" "conteneur absent ou image inattendue (attendu ${expected}, vu '${line}')"
  fi
  log "${service} tourne sur ${expected}"
}

# Nombre de lignes de convergence des migrations dans les logs de l'api (sortie capturée avant le grep : un
# `grep -q` en tube fermerait la sortie de compose et, sous pipefail, ferait échouer la commande).
converged_count() {
  local logs
  logs="$("${compose[@]}" logs --no-color api 2>/dev/null || true)"
  grep -cF "$CONVERGED_LINE" <<<"$logs" || true
}

# Attend que le compteur de convergence dépasse $1 (une relance de l'api ajoute une ligne au même conteneur).
wait_converged_above() {
  local before="$1" i count
  for i in $(seq 1 "$PROBE_TRIES"); do
    count="$(converged_count)"
    if [ "$count" -gt "$before" ]; then
      log "api migrations convergées (${i}/${PROBE_TRIES})"
      return 0
    fi
    sleep "$PROBE_DELAY_S"
  done
  dump_and_fail api "aucune ligne « ${CONVERGED_LINE} » nouvelle après ${PROBE_TRIES} essais"
}

wait_api_health() {
  local i body
  for i in $(seq 1 "$PROBE_TRIES"); do
    body="$(curl -fsS "http://127.0.0.1:${HTTP_PORT}/api/health" 2>/dev/null || true)"
    if [[ "$body" == *'"status":"ok"'* ]]; then
      log "api GET /api/health via Caddy : ${body} (${i}/${PROBE_TRIES})"
      return 0
    fi
    sleep "$PROBE_DELAY_S"
  done
  dump_and_fail api "GET /api/health via Caddy sans corps {\"status\":\"ok\"} après ${PROBE_TRIES} essais"
}

check_api_not_restarted() {
  local restarts
  restarts="$(docker inspect --format '{{.RestartCount}}' "$("${compose[@]}" ps -q api)")"
  if [ "$restarts" != "0" ]; then
    dump_and_fail api "le conteneur a redémarré ${restarts} fois"
  fi
  log "api RestartCount 0"
}

probe_api() {
  wait_converged_above 0
  check_running_image api
  wait_api_health
  local i logs
  for i in $(seq 1 "$PROBE_TRIES"); do
    logs="$("${compose[@]}" logs --no-color api 2>/dev/null || true)"
    if [[ "$logs" == *"Code d'installation"* ]]; then
      # Le code lui-même n'est pas recopié : la ligne suffit à prouver l'amorçage de l'instance fermée.
      log "api code d'installation du premier compte affiché (${i}/${PROBE_TRIES})"
      break
    fi
    if [ "$i" -eq "$PROBE_TRIES" ]; then
      dump_and_fail api "aucune ligne « Code d'installation » dans les logs"
    fi
    sleep "$PROBE_DELAY_S"
  done
  check_api_not_restarted
}

# GET <url> jusqu'à 200 avec le point de montage React dans le corps.
wait_spa_root() {
  local service="$1" url="$2" i body
  for i in $(seq 1 "$PROBE_TRIES"); do
    body="$(curl -fsS "$url" 2>/dev/null || true)"
    if [[ "$body" == *'<div id="root"'* ]]; then
      log "${service} GET ${url} 200 avec <div id=\"root\"> (${i}/${PROBE_TRIES})"
      return 0
    fi
    sleep "$PROBE_DELAY_S"
  done
  dump_and_fail "$service" "GET ${url} sans 200 ni point de montage React après ${PROBE_TRIES} essais"
}

probe_web() {
  check_running_image web
  wait_spa_root web "http://127.0.0.1:${HTTP_PORT}/"
}

probe_portal() {
  check_running_image portal
  wait_spa_root portal "http://127.0.0.1:${PORTAL_PORT}/"
  # Sans cookie, /portal/me doit être refusé par l'api (4xx JSON), pas servi par le fallback SPA (200 HTML).
  local i result status ctype
  for i in $(seq 1 "$PROBE_TRIES"); do
    result="$(curl -sS -o /dev/null -w '%{http_code} %{content_type}' "http://127.0.0.1:${PORTAL_PORT}/portal/me" 2>/dev/null || true)"
    status="${result%% *}"
    ctype="${result#* }"
    if [[ "$status" =~ ^4[0-9][0-9]$ && "$ctype" == *application/json* ]]; then
      log "portal GET /portal/me sans cookie : ${status} ${ctype} (répondu par l'api)"
      return 0
    fi
    sleep "$PROBE_DELAY_S"
  done
  dump_and_fail portal "GET /portal/me sans réponse 4xx JSON de l'api (vu '${result}')"
}

probe_facturx() {
  check_running_image facturx
  local i
  for i in $(seq 1 "$PROBE_TRIES"); do
    if "${compose[@]}" exec -T facturx curl -fsS http://localhost:8000/health >/dev/null 2>&1; then
      log "facturx GET /health 200 (${i}/${PROBE_TRIES})"
      return 0
    fi
    sleep "$PROBE_DELAY_S"
  done
  dump_and_fail facturx "GET /health sans réponse 200 après ${PROBE_TRIES} essais"
}

probed=()
for service in "${services[@]}"; do
  case "$service" in
    api) probe_api; probed+=("api") ;;
    web) probe_web; probed+=("web") ;;
    portal) probe_portal; probed+=("portal") ;;
    facturx) probe_facturx; probed+=("facturx") ;;
  esac
done

if [ "${#probed[@]}" -eq 0 ]; then
  echo "[release-smoke] ECHEC : aucun service sondé parmi : ${services[*]}" >&2
  exit 1
fi

log "SUCCESS ${probed[*]} (${version})"
