import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { assertExternalsResolvable } from "./check-bundle-externals.mjs";

// Construction conditionnelle du bundle d'entreprise (D5). `ee.js` n'existe que si le dépôt contient ee/api/src/index.ts :
// l'édition libre (ee/ supprimé, image publique) se construit donc exactement comme avant et ne produit pas de dist/ee.js.
// Fonction partagée : esbuild.mjs l'appelle aujourd'hui, le script de développement et le harnais e2e s'y branchent
// ensuite, pour qu'aucun des trois ne se construise sans la même garde des imports externes.
// Bibliothèque pure : ni build au premier niveau ni lecture de argv.

export const EE_ENTRY = "ee/api/src/index.ts";

// Séparateur posix ou Windows autour du segment node_modules : esbuild écrit les clés de métafile avec le séparateur de l'OS.
const NODE_MODULES_SEGMENT = /(^|[\\/])node_modules[\\/]/;

/**
 * EE-05 : ee.js ne fusionne aucun code tiers. Un paquet npm inliné dans le bundle propriétaire en changerait la licence
 * effective (copyleft) et échapperait à l'audit des dépendances ; il doit rester externe, donc un fichier séparé.
 *
 * @param {{ inputs?: Record<string, unknown> } | undefined} metafile métafile d'esbuild (`metafile: true`)
 * @param {string} outfile chemin du bundle, cité dans le message
 * @returns {void}
 */
export function assertNoInlinedPackages(metafile, outfile) {
  if (!metafile?.inputs) {
    throw new Error(
      `Garde EE-05 : esbuild n'a pas fourni de métafile pour ${outfile} (ajouter \`metafile: true\`). Sans elle, rien ne serait vérifié.`,
    );
  }
  const inlined = Object.keys(metafile.inputs).filter((input) => NODE_MODULES_SEGMENT.test(input));
  if (inlined.length > 0) {
    throw new Error(
      `Garde EE-05 : ${outfile} fusionne du code tiers (${inlined.join(", ")}). ` +
        "Le code tiers reste un fichier externe séparé, jamais inliné dans le bundle d'entreprise.",
    );
  }
}

/**
 * Construit `<outDir>/ee.js` si l'entrée ee existe sous `repoRoot`. Sans entrée, retire l'ee.js périmé d'un build
 * précédent : sinon l'API charge, derrière une clé valide, un bundle qui ne correspond plus au dépôt.
 *
 * @param {{ build: Function, options: object, repoRoot: string, outDir: string }} params
 *   `build` : esbuild.build ; `options` : apiBuildOptions ; `repoRoot` : racine du dépôt (ou arbre de test).
 * @returns {Promise<boolean>} true si ee.js a été écrit, false si le dépôt n'a pas d'ee/.
 */
export async function buildEeIfPresent({ build, options, repoRoot, outDir }) {
  const entry = resolve(repoRoot, EE_ENTRY);
  const outfile = resolve(outDir, "ee.js");
  if (!existsSync(entry)) {
    // Un build libre ne garde jamais un bundle d'entreprise d'un build antérieur, ni sa source map.
    rmSync(outfile, { force: true });
    rmSync(`${outfile}.map`, { force: true });
    return false;
  }
  const result = await build({ ...options, metafile: true, entryPoints: [entry], outfile });
  try {
    assertExternalsResolvable(result.metafile, outfile);
    assertNoInlinedPackages(result.metafile, outfile);
  } catch (error) {
    // Une garde refuse le bundle : esbuild l'a déjà écrit, on ne le laisse pas sur le disque pour qu'un
    // `node dist/main.js` local ne le charge pas derrière une clé valide.
    rmSync(outfile, { force: true });
    rmSync(`${outfile}.map`, { force: true });
    throw error;
  }
  return true;
}
