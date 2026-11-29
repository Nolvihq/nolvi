#!/usr/bin/env bash
set -euo pipefail

# Dry run local de la release (D-03, D-11, D-15) : mêmes étapes que le workflow de release, sans rien publier.
#
#   bash scripts/release-dry-run.sh [--ref <commit>] [--tag <tag>] [--no-smoke] [service...]
#
# 1. worktree détaché du commit, en LF, dans un dossier temporaire HORS du dépôt (jamais le working tree) ;
# 2. node scripts/release.mjs version <tag> --check-kessel-version ;
# 3. bash scripts/release-images.sh <version> [service...] ;
# 4. sauf --no-smoke, bash scripts/release-smoke.sh <version> [service...].
# Le tag n'est qu'une chaîne : aucun tag git n'est créé ni déplacé, aucune image n'est poussée.

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

log() { echo "[release-dry-run] $*"; }

ref="HEAD"
tag=""
run_smoke=1
services=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --ref) ref="${2:?--ref attend un commit}"; shift 2 ;;
    --tag) tag="${2:?--tag attend un tag}"; shift 2 ;;
    --no-smoke) run_smoke=0; shift ;;
    --*) echo "[release-dry-run] option inconnue : $1" >&2; exit 1 ;;
    *) services+=("$1"); shift ;;
  esac
done

if [ -z "$tag" ]; then
  kessel_version="$(node --input-type=module -e 'import { readKesselVersion } from "./scripts/release.mjs"; console.log(readKesselVersion());')"
  tag="v${kessel_version}"
fi

sha="$(git rev-parse --verify "${ref}^{commit}")"

tmp="$(mktemp -d)"
worktree="${tmp}/src"

cleanup() {
  cd "$repo_root"
  git worktree remove --force "$worktree" >/dev/null 2>&1 || true
  git worktree prune >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

log "worktree détaché de ${sha} dans ${worktree} (hors du dépôt, LF)"
git -c core.autocrlf=false -c core.eol=lf worktree add --detach "$worktree" "$sha" >/dev/null

# Sous-shell : un cwd dans le worktree bloquerait sa suppression sous Windows.
version="$(cd "$worktree" && node scripts/release.mjs version "$tag" --check-kessel-version)"
log "tag ${tag} -> version ${version}"

(cd "$worktree" && bash scripts/release-images.sh "$version" ${services[@]+"${services[@]}"})

smoke_line=""
if [ "$run_smoke" = "1" ]; then
  smoke_log="${tmp}/smoke.log"
  (cd "$worktree" && bash scripts/release-smoke.sh "$version" ${services[@]+"${services[@]}"}) 2>&1 | tee "$smoke_log"
  smoke_line="$(grep '^\[release-smoke\] SUCCESS' "$smoke_log" || true)"
fi

echo
log "tag ${tag}, version ${version}, commit ${sha}"
docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' \
  | grep -F "${KESSEL_IMAGE_PREFIX:-ghcr.io/assinscreedfc/kessel-}" \
  | grep -F -e ":${version} " -e ":latest " || true
if [ -n "$smoke_line" ]; then
  echo "$smoke_line"
fi
echo "Nothing was pushed, no tag was created."
