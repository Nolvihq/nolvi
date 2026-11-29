#!/usr/bin/env bash
set -euo pipefail

# Démarrage à froid des images de release avec docker-compose.release.yml, puis sondes (D-03, D-17).
#
#   bash scripts/release-smoke.sh <version> [service...]
#
# Projet compose kessel-smoke, images ghcr.io/assinscreedfc/kessel-<service>:<version> déjà présentes en local
# (--no-build --pull never : rien n'est construit ni tiré). Tout est supprimé à la sortie (down -v), sauf KEEP_UP=1.
# Sondes de ce tracer : facturx. Le plan 01-08 ajoute api, web et portal.

cd "$(dirname "$0")/.."

log() { echo "[release-smoke] $*"; }

COMPOSE_FILE_NAME="docker-compose.release.yml"
IMAGE_PREFIX="ghcr.io/assinscreedfc/kessel-"
KESSEL_SERVICES=(facturx portal web api)
PROBE_TRIES=60
PROBE_DELAY_S=2

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "[release-smoke] usage : bash scripts/release-smoke.sh <X.Y.Z> [service...] (version reçue : '${version}')" >&2
  exit 1
fi
shift

services=("$@")
if [ "${#services[@]}" -eq 0 ]; then
  mapfile -t services < <(docker compose -f "$COMPOSE_FILE_NAME" config --services 2>/dev/null)
fi

# Fichier d'environnement hors du dépôt : seul KESSEL_IMAGE_TAG pour ce tracer (01-08 ajoute les secrets de l'api).
envfile="$(mktemp)"
printf 'KESSEL_IMAGE_TAG=%s\n' "$version" > "$envfile"

# Invocation compose unique, réutilisée par up, ps, exec, logs et down (un `ps` nu prendrait docker-compose.yml).
compose=(docker compose -p kessel-smoke -f "$COMPOSE_FILE_NAME" --env-file "$envfile")

cleanup() {
  if [ "${KEEP_UP:-0}" != "1" ]; then
    "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -f "$envfile"
}
trap cleanup EXIT

is_kessel_service() {
  case " ${KESSEL_SERVICES[*]} " in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}

# Image locale manquante = échec immédiat, avant tout démarrage.
for service in "${services[@]}"; do
  is_kessel_service "$service" || continue
  image="${IMAGE_PREFIX}${service}:${version}"
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    echo "[release-smoke] ECHEC : image absente en local : ${image}" >&2
    exit 1
  fi
done

log "démarrage à froid : ${services[*]} (tag ${version})"
"${compose[@]}" up -d --no-build --pull never "${services[@]}"

dump_and_fail() {
  local service="$1" reason="$2"
  echo "[release-smoke] ECHEC : ${service} : ${reason}" >&2
  echo "----- docker compose ps -----" >&2
  "${compose[@]}" ps -a >&2 || true
  echo "----- logs ${service} -----" >&2
  "${compose[@]}" logs --tail=50 "$service" >&2 || true
  exit 1
}

# Le conteneur doit tourner sur l'image exacte de la version, pas sur une image locale homonyme.
check_running_image() {
  local service="$1" expected="${IMAGE_PREFIX}$1:${version}"
  local line
  line="$("${compose[@]}" ps --status running --format '{{.Service}} {{.Image}}' | grep "^${service} " || true)"
  if [ "$line" != "${service} ${expected}" ]; then
    dump_and_fail "$service" "conteneur absent ou image inattendue (attendu ${expected}, vu '${line}')"
  fi
  log "${service} tourne sur ${expected}"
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
    facturx) probe_facturx; probed+=("facturx") ;;
  esac
done

if [ "${#probed[@]}" -eq 0 ]; then
  echo "[release-smoke] ECHEC : aucun service sondé parmi : ${services[*]}" >&2
  exit 1
fi

log "SUCCESS ${probed[*]} (${version})"
