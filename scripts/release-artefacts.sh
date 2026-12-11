#!/usr/bin/env bash
set -euo pipefail

# Construit les artefacts de release sans Docker à partir des images déjà construites et testées.
#
#   bash scripts/release-artefacts.sh <X.Y.Z> <dossier-de-sortie> [composant...]
#
# Composants : api, web, portal, facturx (tous par défaut). Fichiers produits dans le dossier de sortie :
# nolvi-api-<version>-linux-x64.tar.gz, nolvi-web-<version>.tar.gz, nolvi-portal-<version>.tar.gz,
# nolvi-facturx-<version>.tar.gz et SHA256SUMS. Les noms viennent de scripts/release-artefacts-check.mjs (source unique).
#
# Aucune image n'est reconstruite : l'image <préfixe><composant>:<version> doit exister en local et son label
# org.opencontainers.image.revision doit égaler git rev-parse HEAD (T-rdm-04). Les artefacts portent donc les mêmes
# octets que les images testées par scripts/release-smoke.sh. Rien n'est poussé, aucune connexion à un registre.
# Préfixe d'image : NOLVI_IMAGE_PREFIX (défaut ghcr.io/nolvihq/nolvi-).
#
# L'arbre de l'API est préparé DANS l'image api (Linux, moteur de schéma debian-openssl-3.0.x, liens pnpm intacts) :
# pnpm y télécharge les paquets d'exécution depuis le registre (l'image n'a pas de store pnpm), figés par
# pnpm-lock.yaml. Le réseau est donc nécessaire.
#
# Sorties : 1 = argument invalide, image absente ou construction échouée ; 2 = refus (dossier de sortie non vide,
# dans le checkout, ou image construite depuis un autre commit).

# Chemin de sortie absolu avant tout changement de dossier.
out_arg="${2:-}"
if [ -n "$out_arg" ]; then
  case "$out_arg" in
    /* | [A-Za-z]:*) ;;
    *) out_arg="$(pwd)/${out_arg}" ;;
  esac
fi

cd "$(dirname "$0")/.."

# Git Bash : pas de conversion automatique des chemins de conteneur ; les chemins hôte passés à docker sont
# convertis explicitement (cygpath -m) quand cygpath existe.
export MSYS_NO_PATHCONV=1

log() { echo "[release-artefacts] $*"; }
fail() {
  echo "[release-artefacts] ECHEC : $*" >&2
  exit 1
}
refuse() {
  echo "[release-artefacts] REFUS : $*" >&2
  exit 2
}

host_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

ALL_COMPONENTS=(api web portal facturx)
IMAGE_PREFIX="${NOLVI_IMAGE_PREFIX:-ghcr.io/nolvihq/nolvi-}"
REVISION_LABEL="org.opencontainers.image.revision"

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "[release-artefacts] usage : bash scripts/release-artefacts.sh <X.Y.Z> <dossier> [composant...] (version reçue : '${version}')" >&2
  exit 1
fi
[ -n "$out_arg" ] || fail "dossier de sortie absent (usage : bash scripts/release-artefacts.sh <X.Y.Z> <dossier> [composant...])"
shift 2

requested=("$@")
if [ "${#requested[@]}" -eq 0 ]; then
  requested=("${ALL_COMPONENTS[@]}")
fi
for component in "${requested[@]}"; do
  case " ${ALL_COMPONENTS[*]} " in
    *" ${component} "*) ;;
    *) fail "composant inconnu : ${component} (attendus : ${ALL_COMPONENTS[*]})" ;;
  esac
done

if [ -e "$out_arg" ] && { [ ! -d "$out_arg" ] || [ -n "$(ls -A "$out_arg")" ]; }; then
  refuse "dossier de sortie existant et non vide : ${out_arg}"
fi

# Le dossier de sortie ne doit pas se trouver dans ce checkout : on compare la racine git de l'ancêtre existant le
# plus proche avec celle de ce checkout (rien n'est créé avant ce contrôle).
nearest="$out_arg"
while [ ! -d "$nearest" ]; do nearest="$(dirname "$nearest")"; done
checkout_top="$(git rev-parse --show-toplevel)"
if out_top="$(git -C "$nearest" rev-parse --show-toplevel 2>/dev/null)" && [ "$out_top" = "$checkout_top" ]; then
  refuse "dossier de sortie dans le checkout (${checkout_top}) : choisir un dossier hors du dépôt"
fi

revision="$(git rev-parse HEAD)"
source_date_epoch="$(git log -1 --format=%ct HEAD)"

# Une image locale construite depuis ce commit par composant Docker : jamais de reconstruction ici.
image_of() { printf '%s%s:%s' "$IMAGE_PREFIX" "$1" "$version"; }

check_image() {
  local image label
  image="$(image_of "$1")"
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    fail "image absente en local : ${image} (la construire avec scripts/release-images.sh ${version})"
  fi
  label="$(docker image inspect --format "{{ index .Config.Labels \"${REVISION_LABEL}\" }}" "$image")"
  if [ "$label" != "$revision" ]; then
    refuse "${image} n'est pas construite depuis ${revision} (label ${REVISION_LABEL} : '${label}')"
  fi
}

for component in "${requested[@]}"; do
  case "$component" in
    api | web | portal) check_image "$component" ;;
  esac
done

mkdir -p "$out_arg"
out_dir="$(cd "$out_arg" && pwd)"

container=""
stage=""
cleanup() {
  local status=$?
  if [ -n "$container" ]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
  if [ -n "$stage" ]; then rm -rf "$stage"; fi
  exit "$status"
}
trap cleanup EXIT

artefact_name() { node scripts/release-artefacts-check.mjs name "$1" "$version"; }

# API : l'arbre est préparé et archivé dans un conteneur de l'image api (scripts/release-api-artefact.sh y est la
# copie du même commit, garantie par le label de révision), puis le tarball est copié vers le dossier de sortie.
build_api() {
  local file top image
  file="$(artefact_name api)"
  top="nolvi-api-${version}"
  image="$(image_of api)"
  container="nolvi-artefacts-api-$$-$(date +%s)"
  log "api : préparation de ${file} dans ${image}"
  docker run --name "$container" --entrypoint bash \
    -e SOURCE_DATE_EPOCH="$source_date_epoch" \
    -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    -e ARTEFACT_VERSION="$version" -e ARTEFACT_TOP="$top" -e ARTEFACT_FILE="$file" \
    "$image" -c '
      set -euo pipefail
      bash scripts/release-api-artefact.sh "$ARTEFACT_VERSION" "/tmp/stage/$ARTEFACT_TOP"
      cd /tmp/stage
      tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@${SOURCE_DATE_EPOCH}" -cf - "$ARTEFACT_TOP" \
        | gzip -n -9 > "/tmp/$ARTEFACT_FILE"
    '
  docker cp "${container}:/tmp/${file}" "$(host_path "$out_dir")/${file}"
  docker rm -f "$container" >/dev/null
  container=""
}

# web et portal : la racine statique de l'image nginx testée (le build Vite), sans rebuild. Aucune configuration
# d'exécution n'existe (URLs relatives, même origine) et la clé publique Stripe est absente exactement comme dans
# l'image web publiée. Le 50x.html est la page par défaut de nginx, pas une sortie de Vite.
build_static() {
  local component="$1" file top image
  file="$(artefact_name "$component")"
  top="nolvi-${component}-${version}"
  image="$(image_of "$component")"
  stage="$(mktemp -d)"
  container="nolvi-artefacts-${component}-$$-$(date +%s)"
  log "${component} : extraction de /usr/share/nginx/html de ${image}"
  docker create --name "$container" "$image" >/dev/null
  docker cp "${container}:/usr/share/nginx/html" "$(host_path "$stage")/${top}"
  docker rm -f "$container" >/dev/null
  container=""
  rm -f "${stage}/${top}/50x.html"
  # Dossier courant = stage et noms nus : GNU tar sous Windows lit « C:/... » comme un hôte distant.
  (cd "$stage" && tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@${source_date_epoch}" -cf - "$top")     | gzip -n -9 > "${out_dir}/${file}"
  rm -rf "$stage"
  stage=""
}

# facturx : les fichiers suivis de HEAD (le commit des images), sans tests/. Le schematron et les XSD viennent de la
# roue factur-x, les polices de apt : aucune donnée hors de app/. Sans Docker, ce qui rend ce composant testable en local.
build_facturx() {
  local file top
  file="$(artefact_name facturx)"
  top="nolvi-facturx-${version}"
  log "facturx : archive de services/facturx à ${revision}"
  git archive --format=tar --prefix="${top}/" "HEAD:services/facturx" app pyproject.toml uv.lock .python-version     | gzip -n -9 > "${out_dir}/${file}"
}

for component in "${requested[@]}"; do
  case "$component" in
    api) build_api ;;
    web | portal) build_static "$component" ;;
    facturx) build_facturx ;;
  esac
done

node scripts/release-artefacts-check.mjs sums "$(host_path "$out_dir")"

log "artefacts dans ${out_dir} :"
(cd "$out_dir" && ls -l | tail -n +2 | awk '{ printf "  %s  %.1f Mo\n", $NF, $5 / 1048576 }')
log "Nothing was pushed."
