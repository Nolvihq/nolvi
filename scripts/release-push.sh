#!/usr/bin/env bash
set -euo pipefail

# Pousse les images de release Kessel déjà construites et testées (D-03, D-04).
#
#   bash scripts/release-push.sh <X.Y.Z> --confirm-push [--latest]
#
# Pousse <préfixe><service>:<version> pour facturx, portal, web et api. Avec --latest, pousse aussi
# <préfixe><service>:latest : le workflow de release ne le demande que si la version est la plus haute des tags
# (node scripts/release.mjs is-latest), pour qu'une relance sur un ancien tag ne ramène jamais latest en arrière.
# Préfixe : KESSEL_IMAGE_PREFIX (défaut ghcr.io/assinscreedfc/kessel-).
# Ne se connecte jamais au registre : l'étape docker/login-action du job publish du workflow de release s'en charge.
# Sans --confirm-push, ou avec une version mal formée, refus (sortie 2) avant tout appel à docker.
# Le dry run local (scripts/release-dry-run.sh) n'appelle jamais ce script.

log() { echo "[release-push] $*"; }

refuse() {
  echo "[release-push] REFUS : $*" >&2
  echo "[release-push] usage : bash scripts/release-push.sh <X.Y.Z> --confirm-push [--latest]" >&2
  exit 2
}

SERVICES=(facturx portal web api)
IMAGE_PREFIX="${KESSEL_IMAGE_PREFIX:-ghcr.io/assinscreedfc/kessel-}"

version="${1:-}"
confirm="${2:-}"
push_latest=false
if [ "$#" -lt 2 ] || [ "$#" -gt 3 ] || [ "$confirm" != "--confirm-push" ]; then
  refuse "--confirm-push absent : aucune image n'est poussée sans confirmation explicite"
fi
if [ "$#" -eq 3 ]; then
  if [ "$3" != "--latest" ]; then
    refuse "option inconnue : '$3' (attendu --latest)"
  fi
  push_latest=true
fi
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  refuse "version mal formée : '${version}' (attendu X.Y.Z)"
fi

# Toutes les images doivent exister avant le premier push : pas de release à moitié publiée.
for service in "${SERVICES[@]}"; do
  image="${IMAGE_PREFIX}${service}:${version}"
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    echo "[release-push] ECHEC : image absente en local : ${image}" >&2
    exit 1
  fi
done

for service in "${SERVICES[@]}"; do
  image="${IMAGE_PREFIX}${service}"
  log "push de ${image}:${version}"
  docker push "${image}:${version}"
  if [ "$push_latest" = true ]; then
    docker tag "${image}:${version}" "${image}:latest"
    log "push de ${image}:latest"
    docker push "${image}:latest"
  fi
done

if [ "$push_latest" = true ]; then
  log "terminé : ${SERVICES[*]} en ${version} et latest"
else
  log "terminé : ${SERVICES[*]} en ${version} (latest inchangé)"
fi
