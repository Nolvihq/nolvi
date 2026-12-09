import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { copyI18nCatalogues } from "./copy-i18n.mjs";
import { assertExternalsResolvable } from "./check-bundle-externals.mjs";
import { buildEeIfPresent } from "./build-ee.mjs";
import { apiBuildOptions, repoRoot } from "./esbuild-options.mjs";

// Build de l'API NestJS pour l'image Docker (Plan 05, FOUND-04).
//
// Stratégie : esbuild bundle UNIQUEMENT le code workspace (`@nolvi/*` + apps/api/src) en un
// seul `apps/api/dist/main.js` (ESM). Tous les paquets node_modules sont EXTERNES
// (--packages=external) : Prisma client généré, pg, better-auth, NestJS gardent leur résolution
// node normale au runtime. On évite ainsi de bundler le moteur Prisma natif et les imports
// dynamiques de better-auth (sources de casse en bundle).
//
// IMPORTANT : la sortie vit DANS apps/api/dist/ (pas à la racine). apps/api déclare ses deps
// runtime dans son package.json -> pnpm les place dans apps/api/node_modules ; le bundle les
// résout en remontant l'arbre (apps/api/dist -> apps/api/node_modules -> node_modules racine).
// Hoister @prisma/client à la racine casserait la résolution de son client généré (.prisma/client).
//
// Les options (alias `@nolvi/*` issus de tsconfig.base.json, plugin SWC, banner, externes) vivent dans
// esbuild-options.mjs : le spec natif tests/ee-load.spec.ts construit avec les mêmes.

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "dist");

// Après chaque bundle, assertExternalsResolvable vérifie que ses imports externes se résolvent depuis apps/api/dist :
// le build Docker et la CI échouent ici, au lieu de produire une image qui boucle sur migrate.js (G-07-1).

// Une seule liste, une seule boucle : ajouter une entrée ne peut pas contourner la garde.
const entries = [
  // main.js : serveur NestJS.
  ["main", "src/main.ts"],
  // migrate.js : bootstrap Prisma (migrate deploy + baseline) puis migration additive Better Auth.
  ["migrate", "src/migrate-entrypoint.ts"],
  // cli.js : commandes d'exploitation (reset-password), sortie sur le terminal de l'opérateur.
  ["cli", "src/cli.ts"],
];

for (const [name, entry] of entries) {
  const outfile = resolve(outDir, `${name}.js`);
  const result = await build({
    ...apiBuildOptions,
    entryPoints: [resolve(here, entry)],
    outfile,
  });
  assertExternalsResolvable(result.metafile, outfile);
}

// Catalogues i18n (fr/, en/) à côté des bundles : nestjs-i18n les lit au runtime depuis le dossier du bundle.
await copyI18nCatalogues(outDir);

// D5 : ee.js n'est construit que si le dépôt contient l'entrée d'ee (voir build-ee.mjs). Sans ee/, le build libre est inchangé.
const builtEe = await buildEeIfPresent({ build, options: apiBuildOptions, repoRoot, outDir });

console.log(`api build OK -> apps/api/dist/main.js + migrate.js + cli.js${builtEe ? " + ee.js" : ""}`);
