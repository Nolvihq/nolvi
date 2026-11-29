#!/usr/bin/env bash
set -euo pipefail

# Construit les images de release Kessel, une à la fois (D-03, D-15).
#
#   bash scripts/release-images.sh <version> [service...]
#
# Services : facturx, portal, web, api (construits dans cet ordre). Image <préfixe><service>, tags <version> et latest.
# Préfixe : KESSEL_IMAGE_PREFIX (défaut ghcr.io/assinscreedfc/kessel-). Aucun push : les images restent locales.
#
# Garde D-15 : refuse de construire depuis un checkout qui contient le moindre fichier non suivi ou ignoré (le
# working tree principal a node_modules et des dossiers privés gitignorés qu'un contexte de build capturerait).
# On construit depuis le worktree détaché et propre que crée scripts/release-dry-run.sh.

cd "$(dirname "$0")/.."

log() { echo "[release-images] $*"; }

ALL_SERVICES=(facturx portal web api)
IMAGE_PREFIX="${KESSEL_IMAGE_PREFIX:-ghcr.io/assinscreedfc/kessel-}"

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "[release-images] usage : bash scripts/release-images.sh <X.Y.Z> [service...] (version reçue : '${version}')" >&2
  exit 1
fi
shift

requested=("$@")
if [ "${#requested[@]}" -eq 0 ]; then
  requested=("${ALL_SERVICES[@]}")
fi
for service in "${requested[@]}"; do
  case " ${ALL_SERVICES[*]} " in
    *" ${service} "*) ;;
    *) echo "[release-images] service inconnu : ${service} (attendus : ${ALL_SERVICES[*]})" >&2; exit 1 ;;
  esac
done

# Garde du checkout propre. Toute la sortie est consommée (wc -l) : un `grep -q` fermerait le tube et, sous
# pipefail, une mort de git par SIGPIPE ferait passer la garde. autocrlf forcé à false : un worktree LF sous
# Windows ne doit pas sembler modifié.
log "vérification du checkout propre ($(pwd))"
if ! dirty_count="$(git -c core.autocrlf=false status --porcelain --ignored --untracked-files=all | wc -l)"; then
  echo "[release-images] ECHEC : git status a échoué, construction refusée" >&2
  exit 2
fi
dirty_count="${dirty_count//[[:space:]]/}"
if [ "$dirty_count" -gt 0 ]; then
  echo "[release-images] REFUS : ${dirty_count} fichier(s) non suivi(s), ignoré(s) ou modifié(s) dans ce checkout." >&2
  echo "[release-images] Une image de release se construit depuis un worktree propre d'un commit :" >&2
  echo "[release-images]   bash scripts/release-dry-run.sh --ref <commit> --tag <tag> [service...]" >&2
  exit 2
fi

revision="$(git rev-parse HEAD)"
created="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Contexte et Dockerfile de chaque service (mêmes valeurs que docker-compose.yml).
build_args_for() {
  case "$1" in
    facturx) context_dir="services/facturx"; dockerfile="services/facturx/Dockerfile" ;;
    portal) context_dir="."; dockerfile="apps/portal/Dockerfile" ;;
    web) context_dir="."; dockerfile="apps/web/Dockerfile" ;;
    api) context_dir="."; dockerfile="apps/api/Dockerfile" ;;
  esac
}

for service in "${ALL_SERVICES[@]}"; do
  case " ${requested[*]} " in
    *" ${service} "*) ;;
    *) continue ;;
  esac
  build_args_for "$service"
  image="${IMAGE_PREFIX}${service}"
  log "construction de ${image}:${version} (contexte ${context_dir}, ${dockerfile}, révision ${revision})"
  started="$(date +%s)"
  docker build \
    --file "$dockerfile" \
    --tag "${image}:${version}" \
    --tag "${image}:latest" \
    --label "org.opencontainers.image.source=https://github.com/assinscreedFC/kessel" \
    --label "org.opencontainers.image.version=${version}" \
    --label "org.opencontainers.image.revision=${revision}" \
    --label "org.opencontainers.image.licenses=AGPL-3.0-only" \
    --label "org.opencontainers.image.title=kessel-${service}" \
    --label "org.opencontainers.image.created=${created}" \
    "$context_dir"
  log "${image}:${version} construite en $(( $(date +%s) - started )) s"
done

log "terminé : ${requested[*]} en ${version}"
