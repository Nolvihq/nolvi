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
  # Lecture dans une variable d'abord : l'échec d'une substitution de processus ne ferait pas échouer set -e, et un
  # fichier compose cassé donnerait une liste vide, signalée trop tard et sans sa vraie cause.
  listed="$(docker compose -f "$compose_file" config --services)" || {
    echo "[release-smoke] ECHEC : docker compose config --services a échoué pour ${compose_file}" >&2
    exit 1
  }
  if [ -z "$listed" ]; then
    echo "[release-smoke] ECHEC : aucun service dans ${compose_file}" >&2
    exit 1
  fi
  mapfile -t services <<<"$listed"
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

drill_step=""

cleanup() {
  local status=$?
  # Une commande de l'exercice opérateur qui échoue (set -e) arrive ici : on nomme l'étape avant le down -v.
  if [ "$status" -ne 0 ] && [ -n "$drill_step" ]; then
    echo "[release-smoke] ECHEC : étape de l'exercice opérateur : ${drill_step}" >&2
    "${compose[@]}" logs --tail=50 api >&2 || true
  fi
  cd /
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

# Exercice opérateur (OSS-04), dès que l'api est sondée : sauvegarde et restauration de la base dans une base
# recréée, sauvegarde et restauration du volume MinIO, mise à jour du tag d'image. Les lignes de commande sont
# celles du guide d'auto-hébergement (docs/self-hosting.md, plan 01-10, comparées par une spec de parité), une
# commande par ligne, sur les variables COMPOSE, ENV_FILE, MINIO_VOLUME et NEW_TAG. Le guide les lance depuis le
# dossier d'installation ; le smoke depuis son dossier mktemp, où vivent le dump et l'archive (supprimés à la sortie).
# Pas de `pull` ici : les images sont locales.
drill_begin() {
  drill_step="$1"
  drill_started="$(date +%s)"
}

drill_end() {
  log "drill ${drill_step} OK ($(( $(date +%s) - drill_started )) s)"
  drill_step=""
}

minio_has_bucket() {
  docker run --rm -v "$MINIO_VOLUME":/data "$ALPINE_IMAGE" test -d /data/kessel-signed
}

if in_list api "${probed[@]}"; then
  COMPOSE="docker compose -p kessel-smoke -f ${compose_file} --env-file ${ENV_FILE}"
  MINIO_VOLUME="kessel-smoke_miniodata"
  NEW_TAG="latest"
  ALPINE_IMAGE="alpine:3.24"
  cd "$tmp"

  drill_begin "comptage des migrations"
  migrations_before="$($COMPOSE exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select count(*) from \"_prisma_migrations\""')"
  migrations_before="${migrations_before//[[:space:]]/}"
  [[ "$migrations_before" =~ ^[1-9][0-9]*$ ]] || { echo "[release-smoke] ECHEC : comptage _prisma_migrations illisible ('${migrations_before}')" >&2; exit 1; }
  log "drill _prisma_migrations : ${migrations_before} ligne(s)"
  drill_end

  drill_begin "sauvegarde de la base (pg_dump -Fc)"
  $COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > kessel-db.dump
  [ -s kessel-db.dump ] || { echo "[release-smoke] ECHEC : kessel-db.dump vide" >&2; exit 1; }
  log "drill kessel-db.dump : $(wc -c < kessel-db.dump) octets"
  drill_end

  drill_begin "restauration dans une base recréée (pg_restore)"
  converged_before="$(converged_count)"
  $COMPOSE stop api
  $COMPOSE exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
  $COMPOSE exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < kessel-db.dump
  $COMPOSE up -d api
  wait_converged_above "$converged_before"
  wait_api_health
  check_api_not_restarted
  migrations_after="$($COMPOSE exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select count(*) from \"_prisma_migrations\""')"
  migrations_after="${migrations_after//[[:space:]]/}"
  if [ "$migrations_after" != "$migrations_before" ]; then
    echo "[release-smoke] ECHEC : _prisma_migrations ${migrations_before} avant, ${migrations_after} après la restauration" >&2
    exit 1
  fi
  log "drill _prisma_migrations inchangé après restauration : ${migrations_after}"
  drill_end

  drill_begin "sauvegarde et restauration du volume MinIO"
  minio_has_bucket || { echo "[release-smoke] ECHEC : bucket kessel-signed absent du volume avant la sauvegarde" >&2; exit 1; }
  docker run --rm -v "$MINIO_VOLUME":/data alpine:3.24 tar czf - -C /data . > kessel-minio.tgz
  [ -s kessel-minio.tgz ] || { echo "[release-smoke] ECHEC : kessel-minio.tgz vide" >&2; exit 1; }
  $COMPOSE stop minio
  docker run --rm -i -v "$MINIO_VOLUME":/data alpine:3.24 sh -c 'find /data -mindepth 1 -delete && tar xzf - -C /data' < kessel-minio.tgz
  $COMPOSE start minio
  minio_has_bucket || { echo "[release-smoke] ECHEC : bucket kessel-signed absent du volume après la restauration" >&2; exit 1; }
  wait_api_health
  log "drill kessel-minio.tgz : $(wc -c < kessel-minio.tgz) octets, bucket kessel-signed restauré"
  drill_end

  drill_begin "mise à jour du tag d'image (KESSEL_IMAGE_TAG=${NEW_TAG})"
  api_before="$("${compose[@]}" ps -q api)"
  grep -q '^KESSEL_IMAGE_TAG=' "$ENV_FILE" && sed -i "s/^KESSEL_IMAGE_TAG=.*/KESSEL_IMAGE_TAG=$NEW_TAG/" "$ENV_FILE" || echo "KESSEL_IMAGE_TAG=$NEW_TAG" >> "$ENV_FILE"
  $COMPOSE up -d
  if [ "$("${compose[@]}" ps -q api)" = "$api_before" ]; then
    dump_and_fail api "conteneur api non recréé après le changement de KESSEL_IMAGE_TAG"
  fi
  for service in "${KESSEL_SERVICES[@]}"; do
    check_running_image "$service" "$NEW_TAG"
  done
  wait_converged_above 0
  wait_api_health
  drill_end

  cd /
  log "drill OK: backup, restore, minio, update"
fi

log "SUCCESS ${probed[*]} (${version})"
