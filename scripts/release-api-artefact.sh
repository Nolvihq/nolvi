#!/usr/bin/env bash
set -euo pipefail

# Prépare l'arbre d'exécution de l'API pour l'artefact nolvi-api-<version>-linux-x64.tar.gz.
#
#   bash scripts/release-api-artefact.sh <X.Y.Z> <dossier-de-préparation>
#
# À lancer depuis une racine d'espace de travail où apps/api/dist est construit et le client Prisma généré : dans
# l'image api (WORKDIR /app), ou dans un checkout de développement pour la répétition locale. Le dossier de
# préparation ne doit pas exister ou doit être vide ; son nom de base est le dossier racine du tarball
# (nolvi-api-<version>). Pas de tar ici : l'appelant archive sous Linux (scripts/release-artefacts.sh).
#
# Contenu (liste blanche, T-rdm-01) : start.sh, package.json, dist/ et node_modules/ de production seulement.
#   - pnpm deploy --legacy --prod : dépendances d'exécution de l'API, copie injectée de @nolvi/db (migrations,
#     baseline, prisma.config.ts) et CLI prisma avec son moteur de schéma. Un seul deploy : celui de @nolvi/db sans
#     --prod entraînerait tous les devDependencies racine (nx, eslint, playwright, vitest...).
#   - le client Prisma généré n'est pas dans le deploy : on le copie à côté de l'instance @prisma/client déployée.
# Auto-contrôle à la fin : les trois bundles se chargent et prisma valide le schéma depuis le paquet @nolvi/db.

cd "$(dirname "$0")/.."

log() { echo "[release-api-artefact] $*"; }
die() {
  echo "[release-api-artefact] ECHEC : $*" >&2
  exit 1
}

host_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

DUMMY_DATABASE_URL="postgresql://check:check@127.0.0.1:1/check"
MAIN_TIMEOUT_S=60
# Dans l'image, pnpm (corepack) et les paquets viennent du registre : une erreur réseau passagère ne doit pas faire
# échouer la release après la construction des images.
DEPLOY_ATTEMPTS=3
DEPLOY_RETRY_DELAY_S=15

version="${1:-}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "[release-api-artefact] usage : bash scripts/release-api-artefact.sh <X.Y.Z> <dossier> (version reçue : '${version}')" >&2
  exit 1
fi
stage_arg="${2:-}"
[ -n "$stage_arg" ] || die "dossier de préparation absent"
if [ -e "$stage_arg" ] && { [ ! -d "$stage_arg" ] || [ -n "$(ls -A "$stage_arg")" ]; }; then
  die "dossier de préparation existant et non vide : ${stage_arg}"
fi
[ -f apps/api/dist/main.js ] || die "apps/api/dist/main.js absent : construire l'API d'abord (node apps/api/esbuild.mjs)"

# Chemin natif (Windows : C:/...) pour pnpm, node et les outils shell.
mkdir -p "$stage_arg"
stage="$(host_path "$(cd "$stage_arg" && pwd)")"
rmdir "$stage"

# Pas de --frozen-lockfile : le deploy hérité l'accepte mais l'ignore (une dépendance absente du lockfile s'installe
# quand même). La conformité au lockfile est donc vérifiée après le deploy (lockcheck, plus bas).
for attempt in $(seq 1 "$DEPLOY_ATTEMPTS"); do
  log "pnpm deploy --legacy --prod vers ${stage} (tentative ${attempt}/${DEPLOY_ATTEMPTS})"
  if pnpm --filter api deploy --legacy --prod --prefer-offline "$stage"; then
    break
  fi
  rm -rf "$stage"
  [ "$attempt" -lt "$DEPLOY_ATTEMPTS" ] || die "pnpm deploy a échoué ${DEPLOY_ATTEMPTS} fois"
  sleep "$DEPLOY_RETRY_DELAY_S"
done

# Liste blanche : le deploy copie aussi src/, coverage/, Dockerfile, .env.example, .swcrc... Seuls package.json
# (type module, nécessaire aux bundles) et node_modules restent.
find "$stage" -mindepth 1 -maxdepth 1 ! -name package.json ! -name node_modules -exec rm -rf {} +

# Le deploy résout les peers optionnels (better-auth...) depuis les devDependencies racine : vitest et @vitest/*
# (outil de test, jamais chargé à l'exécution) entrent dans le store .pnpm de production. On les retire ; les liens
# de peer optionnel qui y menaient restent sans cible, ce que Node ignore tant que rien ne les importe.
rm -rf "$stage"/node_modules/.pnpm/vitest@* "$stage"/node_modules/.pnpm/@vitest+*

# Les scripts .bin de pnpm figent le chemin absolu de préparation (/tmp/stage/...) : faux une fois extraits, et rien
# ne les utilise (start.sh appelle node directement, migrate.js résout la CLI prisma par createRequire).
find "$stage/node_modules" -type d -name .bin -prune -exec rm -rf {} +

# Le hoist caché de pnpm garde un lien vers le paquet déployé lui-même (apps/api de l'espace de travail, chemin
# absolu hors de l'arbre) : refusé par le contrôle de l'archive et sans cible chez l'opérateur. Rien ne l'importe.
rm -rf "$stage/node_modules/.pnpm/node_modules/api"

# Chaque paquet installé doit être une entrée de pnpm-lock.yaml, à la même intégrité : sinon l'artefact embarquerait
# une version ni testée ni auditée.
node scripts/release-artefacts-check.mjs lockcheck "$stage" pnpm-lock.yaml || die "arbre déployé non conforme à pnpm-lock.yaml"

mkdir -p "$stage/dist"
for name in main.js migrate.js cli.js; do
  [ -f "apps/api/dist/${name}" ] || die "apps/api/dist/${name} absent"
  cp "apps/api/dist/${name}" "$stage/dist/${name}"
  [ -f "apps/api/dist/${name}.map" ] && cp "apps/api/dist/${name}.map" "$stage/dist/${name}.map"
done
for lang in fr en; do
  [ -d "apps/api/dist/${lang}" ] || die "apps/api/dist/${lang} absent (catalogues i18n)"
  cp -R "apps/api/dist/${lang}" "$stage/dist/${lang}"
done

cp scripts/release-api-start.sh "$stage/start.sh"
chmod 755 "$stage/start.sh"

# Dossier .prisma du client généré, à deux niveaux au-dessus de la vraie position de @prisma/client (le client vit à
# côté de l'instance pnpm, jamais hoisté). Source et cible se trouvent par résolution, jamais par glob : le store
# peut porter plusieurs instances @prisma/client dont une partie seulement a un client généré.
prisma_dot_dir() {
  node -e '
    const { realpathSync } = require("node:fs");
    const { dirname, join } = require("node:path");
    const client = realpathSync(join(process.argv[1], "node_modules", "@prisma", "client"));
    console.log(join(dirname(dirname(client)), ".prisma"));
  ' "$1"
}
source_dot="$(prisma_dot_dir "$(pwd)/apps/api")"
target_dot="$(prisma_dot_dir "$stage")"
[ -f "${source_dot}/client/default.js" ] || die "client Prisma généré absent (${source_dot}/client/default.js) : lancer prisma generate d'abord"
log "client Prisma : copie de ${source_dot} vers ${target_dot}"
cp -R "$source_dot" "$target_dot"

# ---- Auto-contrôle : environnement vide sauf PATH et les variables listées ----
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
base_env=(PATH="$PATH")
# Windows : node a besoin de SystemRoot même avec un environnement vide.
[ -n "${SYSTEMROOT:-}" ] && base_env+=(SYSTEMROOT="$SYSTEMROOT")

# a) migrate.js sans environnement : configuration invalide, code 3 (il se charge donc et atteint sa garde).
code=0
env -i "${base_env[@]}" node "$stage/dist/migrate.js" >"$tmp/migrate.out" 2>&1 || code=$?
[ "$code" -eq 3 ] || die "migrate.js sans environnement : code ${code} (attendu 3), sortie : $(tail -n 3 "$tmp/migrate.out")"

# b) cli.js sans DATABASE_URL : code 1 et message nommant DATABASE_URL sur stderr.
code=0
env -i "${base_env[@]}" node "$stage/dist/cli.js" >/dev/null 2>"$tmp/cli.err" || code=$?
[ "$code" -eq 1 ] || die "cli.js sans DATABASE_URL : code ${code} (attendu 1)"
grep -q "DATABASE_URL" "$tmp/cli.err" || die "cli.js : le message d'erreur ne nomme pas DATABASE_URL"

# c) main.js : s'arrête sur la configuration (BETTER_AUTH_URL) sans erreur de chargement de module.
code=0
timeout "$MAIN_TIMEOUT_S" env -i "${base_env[@]}" NODE_ENV=production DATABASE_URL="$DUMMY_DATABASE_URL" \
  node "$stage/dist/main.js" >"$tmp/main.out" 2>&1 || code=$?
[ "$code" -eq 124 ] && die "main.js ne s'arrête pas en ${MAIN_TIMEOUT_S} s sans configuration"
[ "$code" -ne 0 ] || die "main.js est sorti avec le code 0 sans configuration"
for bad in ERR_MODULE_NOT_FOUND SyntaxError "did not initialize"; do
  if grep -q "$bad" "$tmp/main.out"; then
    die "main.js : erreur de chargement '${bad}' : $(grep -m1 "$bad" "$tmp/main.out")"
  fi
done

# d) prisma valide le schéma depuis le paquet @nolvi/db déployé ; la CLI se résout comme resolvePrismaBin
#    (createRequire depuis le package.json du paquet db).
db_dir="$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$stage/node_modules/@nolvi/db")"
prisma_bin="$(node -e '
  const { createRequire } = require("node:module");
  const { dirname, join } = require("node:path");
  const fromDb = createRequire(join(process.argv[1], "package.json"));
  console.log(join(dirname(fromDb.resolve("prisma/package.json")), "build", "index.js"));
' "$db_dir")"
code=0
(cd "$db_dir" && env -i "${base_env[@]}" DATABASE_URL="$DUMMY_DATABASE_URL" CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1 \
  node "$prisma_bin" validate) >"$tmp/validate.out" 2>&1 || code=$?
[ "$code" -eq 0 ] || die "prisma validate depuis ${db_dir} : code ${code}, sortie : $(tail -n 5 "$tmp/validate.out")"

log "OK : ${stage} (migrate.js, cli.js, main.js se chargent, prisma valide le schéma)"
