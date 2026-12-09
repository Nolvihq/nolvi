import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { assertExternalsResolvable } from "./check-bundle-externals.mjs";

// Construction conditionnelle du bundle d'entreprise (D5). `ee.js` n'existe que si le dépôt contient ee/api/src/index.ts :
// l'édition libre (ee/ supprimé, image publique) se construit donc exactement comme avant et ne produit pas de dist/ee.js.
// Fonction partagée : esbuild.mjs l'appelle aujourd'hui, le script de développement et le harnais e2e s'y branchent
// ensuite, pour qu'aucun des trois ne se construise sans la même garde des imports externes.
// Bibliothèque pure : ni build au premier niveau ni lecture de argv.

export const EE_ENTRY = "ee/api/src/index.ts";

/**
 * Construit `<outDir>/ee.js` si l'entrée ee existe sous `repoRoot`.
 *
 * @param {{ build: Function, options: object, repoRoot: string, outDir: string }} params
 *   `build` : esbuild.build ; `options` : apiBuildOptions ; `repoRoot` : racine du dépôt (ou arbre de test).
 * @returns {Promise<boolean>} true si ee.js a été écrit, false si le dépôt n'a pas d'ee/.
 */
export async function buildEeIfPresent({ build, options, repoRoot, outDir }) {
  const entry = resolve(repoRoot, EE_ENTRY);
  if (!existsSync(entry)) return false;
  const outfile = resolve(outDir, "ee.js");
  const result = await build({ ...options, metafile: true, entryPoints: [entry], outfile });
  assertExternalsResolvable(result.metafile, outfile);
  return true;
}
