#!/usr/bin/env bash
set -euo pipefail

# Dry run local de la release (D-03, D-11, D-15) : mêmes étapes que le workflow de release, sans rien publier.
#
#   bash scripts/release-dry-run.sh [--ref <commit>] [--tag <tag>] [--no-smoke] [--no-artefacts]
#                                   [--artefacts-dir <dossier>] [service...]
#
# 1. worktree détaché du commit, en LF, dans un dossier temporaire HORS du dépôt (jamais le working tree) ;
# 2. node scripts/release.mjs version <tag> --check-nolvi-version ;
# 3. bash scripts/release-images.sh <version> [service...] ;
# 4. sauf --no-smoke, bash scripts/release-smoke.sh <version> [service...] ;
# 5. sauf --no-artefacts, bash scripts/release-artefacts.sh puis scripts/release-artefacts-smoke.sh (avec --no-boot si
#    --no-smoke) : les tarballs d'installation sans Docker et SHA256SUMS. Ils sont supprimés avec le dossier
#    temporaire, sauf avec --artefacts-dir <dossier> (inexistant ou vide, hors du dépôt) qui les garde. Le réseau est
#    nécessaire : pnpm télécharge les paquets d'exécution de l'API dans l'image api.
# Le tag n'est qu'une chaîne : aucun tag git n'est créé ni déplacé, aucune image n'est poussée.

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

log() { echo "[release-dry-run] $*"; }

ref="HEAD"
tag=""
run_smoke=1
run_artefacts=1
artefacts_dir=""
services=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --ref) ref="${2:?--ref attend un commit}"; shift 2 ;;
    --tag) tag="${2:?--tag attend un tag}"; shift 2 ;;
    --no-smoke) run_smoke=0; shift ;;
    --no-artefacts) run_artefacts=0; shift ;;
    --artefacts-dir) artefacts_dir="${2:?--artefacts-dir attend un dossier}"; shift 2 ;;
    --*) echo "[release-dry-run] option inconnue : $1" >&2; exit 1 ;;
    *) services+=("$1"); shift ;;
  esac
done

if [ -z "$tag" ]; then
  nolvi_version="$(node --input-type=module -e 'import { readNolviVersion } from "./scripts/release.mjs"; console.log(readNolviVersion());')"
  tag="v${nolvi_version}"
fi

# release-artefacts.sh tourne dans le worktree et ne refuse que ce worktree : le checkout principal se contrôle ici,
# avant la construction des images (même règle : racine git de l'ancêtre existant le plus proche).
if [ "$run_artefacts" = "1" ] && [ -n "$artefacts_dir" ]; then
  nearest="$artefacts_dir"
  while [ ! -d "$nearest" ]; do nearest="$(dirname "$nearest")"; done
  if out_top="$(git -C "$nearest" rev-parse --show-toplevel 2>/dev/null)" && [ "$out_top" = "$(git rev-parse --show-toplevel)" ]; then
    echo "[release-dry-run] --artefacts-dir dans le dépôt (${out_top}) : choisir un dossier hors du dépôt" >&2
    exit 2
  fi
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
version="$(cd "$worktree" && node scripts/release.mjs version "$tag" --check-nolvi-version)"
log "tag ${tag} -> version ${version}"

(cd "$worktree" && bash scripts/release-images.sh "$version" ${services[@]+"${services[@]}"})

smoke_line=""
if [ "$run_smoke" = "1" ]; then
  smoke_log="${tmp}/smoke.log"
  (cd "$worktree" && bash scripts/release-smoke.sh "$version" ${services[@]+"${services[@]}"}) 2>&1 | tee "$smoke_log"
  smoke_line="$(grep '^\[release-smoke\] SUCCESS' "$smoke_log" || true)"
fi

artefacts_line=""
if [ "$run_artefacts" = "1" ]; then
  artefacts_kept=1
  if [ -z "$artefacts_dir" ]; then
    artefacts_dir="${tmp}/artefacts"
    artefacts_kept=0
  else
    # Chemin absolu avant tout changement de dossier (le sous-shell se place dans le worktree).
    case "$artefacts_dir" in
      /* | [A-Za-z]:*) ;;
      *) artefacts_dir="$(pwd)/${artefacts_dir}" ;;
    esac
  fi
  (cd "$worktree" && bash scripts/release-artefacts.sh "$version" "$artefacts_dir" ${services[@]+"${services[@]}"})
  boot_args=()
  if [ "$run_smoke" = "0" ]; then boot_args+=(--no-boot); fi
  (cd "$worktree" && bash scripts/release-artefacts-smoke.sh "$version" "$artefacts_dir" ${boot_args[@]+"${boot_args[@]}"} ${services[@]+"${services[@]}"})
  if [ "$artefacts_kept" = "1" ]; then
    artefacts_line="artefacts conservés dans ${artefacts_dir}"
  else
    artefacts_line="artefacts supprimés avec le dossier temporaire (--artefacts-dir pour les garder)"
  fi
fi

echo
log "tag ${tag}, version ${version}, commit ${sha}"
docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' \
  | grep -F "${NOLVI_IMAGE_PREFIX:-ghcr.io/nolvihq/nolvi-}" \
  | grep -F -e ":${version} " -e ":latest " || true
if [ -n "$smoke_line" ]; then
  echo "$smoke_line"
fi
if [ -n "$artefacts_line" ]; then
  log "$artefacts_line"
  ls -l "$artefacts_dir" | tail -n +2 | awk '{ printf "  %s  %.1f Mo\n", $NF, $5 / 1048576 }'
fi
echo "Nothing was pushed, no tag was created."
