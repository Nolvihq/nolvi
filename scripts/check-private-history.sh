#!/usr/bin/env bash
# Preuve que aucun chemin privé n'est suivi par git ni présent dans l'historique complet (D-09).
# Usage : bash scripts/check-private-history.sh [fichier-liste]   (défaut : scripts/private-paths.txt)
# Codes de sortie : 0 propre, 1 chemin privé trouvé, 2 clone superficiel, 3 auto-contrôle en échec.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
LIST="${1:-scripts/private-paths.txt}"

# Un clone superficiel ne voit pas l'historique : la preuve passerait à vide.
if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  echo "[private-history] ERREUR : dépôt superficiel, l'historique complet est requis (git fetch --unshallow)" >&2
  exit 2
fi

# Lit la liste en retirant les CR (checkout Windows en CRLF) : un CR final rendrait chaque pathspec
# sans correspondance et la preuve passerait à vide.
read_paths() {
  tr -d '\r' < "$LIST" | grep -v -e '^[[:space:]]*#' -e '^[[:space:]]*$' || true
}

count_commits() {
  git log --all --format=%H -- "$1" | wc -l | tr -d ' '
}

# Contrôle positif : la même méthode doit trouver des commits pour un chemin qui existe.
if [ "$(count_commits package.json)" -eq 0 ]; then
  echo "[private-history] ERREUR : auto-contrôle en échec, aucun commit trouvé pour package.json" >&2
  exit 3
fi

total=0
failed=0
while IFS= read -r path; do
  tracked=$(git ls-files -- "$path" | wc -l | tr -d ' ')
  commits=$(count_commits "$path")
  printf '[private-history] %-45s suivis=%s commits=%s\n' "$path" "$tracked" "$commits"
  total=$((total + 1))
  if [ "$tracked" -gt 0 ] || [ "$commits" -gt 0 ]; then
    failed=$((failed + 1))
  fi
done < <(read_paths)

if [ "$total" -eq 0 ]; then
  echo "[private-history] ERREUR : liste vide ou illisible : $LIST" >&2
  exit 3
fi
if [ "$failed" -gt 0 ]; then
  echo "[private-history] ECHEC : $failed chemin(s) privé(s) suivi(s) ou présent(s) dans l'historique" >&2
  exit 1
fi
echo "[private-history] OK: $total paths, 0 tracked, 0 commits"
