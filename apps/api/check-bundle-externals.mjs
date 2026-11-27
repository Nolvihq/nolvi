import { createRequire, isBuiltin } from "node:module";
import { resolve } from "node:path";

// Garde du build de l'API (G-07-1). esbuild.mjs bundle le code workspace avec `packages: "external"` : chaque paquet npm
// importé reste un import nu, résolu par Node AU RUNTIME depuis le dossier du bundle (apps/api/dist, puis
// apps/api/node_modules, puis node_modules racine). Un paquet que seul un paquet du monorepo déclare n'est pas lié dans
// apps/api/node_modules par pnpm : le bundle échoue alors au démarrage, pas au build. Cette garde lit les imports
// réellement émis (métafile d'esbuild) et refuse le build si l'un d'eux ne se résout pas depuis le bundle.
//
// Partagé par esbuild.mjs et par le harnais UAT (e2e/build-harness.mjs).

const MISSING_CODE = "MODULE_NOT_FOUND";
// Le dossier du paquet a été trouvé, ses `exports` n'ont simplement ni condition require ni default (paquet ESM seul).
const PRESENT_BUT_ESM_ONLY_CODE = "ERR_PACKAGE_PATH_NOT_EXPORTED";
const WORKSPACE_SCOPE = "@kessel/";

/**
 * Lève une erreur si un import externe du bundle ne se résout pas depuis le dossier du bundle.
 *
 * @param {{ outputs?: Record<string, { imports?: Array<{ path: string, kind: string, external?: boolean }> }> } | undefined} metafile
 *   métafile d'esbuild (`metafile: true`)
 * @param {string} outfile chemin du bundle ; rendu absolu, car createRequire refuse un chemin relatif
 * @returns {void}
 */
export function assertExternalsResolvable(metafile, outfile) {
  const outputs = Object.values(metafile?.outputs ?? {});
  if (outputs.length === 0) {
    throw new Error(
      `Garde des imports externes : esbuild n'a pas fourni de métafile pour ${outfile} (ajouter \`metafile: true\`). ` +
        "Sans elle, rien ne serait vérifié.",
    );
  }

  const bundlePath = resolve(outfile);
  const requireFromBundle = createRequire(bundlePath);
  const externals = new Set(
    outputs.flatMap((output) =>
      (output.imports ?? []).filter((entry) => entry.external && !isBuiltin(entry.path)).map((entry) => entry.path),
    ),
  );

  const workspaceLeft = [];
  const missing = [];
  for (const specifier of externals) {
    if (specifier.startsWith(WORKSPACE_SCOPE)) {
      workspaceLeft.push(specifier);
      continue;
    }
    try {
      requireFromBundle.resolve(specifier);
    } catch (error) {
      if (error?.code === PRESENT_BUT_ESM_ONLY_CODE) continue;
      if (error?.code !== MISSING_CODE) throw error;
      missing.push(specifier);
    }
  }

  const problems = [];
  if (missing.length > 0) {
    problems.push(
      `le bundle ${outfile} importe des paquets que Node ne trouvera pas depuis son dossier : ${missing.sort().join(", ")}. ` +
        "Déclarer chacun dans apps/api/package.json, à la version exacte déjà présente dans pnpm-lock.yaml " +
        "(règle de .npmrc : apps/api déclare les dépendances d'exécution des paquets qu'il inline).",
    );
  }
  if (workspaceLeft.length > 0) {
    problems.push(
      `le bundle ${outfile} laisse externes des paquets du monorepo : ${workspaceLeft.sort().join(", ")}. ` +
        "Node ne sait pas exécuter leurs sources TypeScript : ajouter l'alias (esbuild) ou le chemin tsconfig qui les inline.",
    );
  }
  if (problems.length > 0) {
    throw new Error(`Garde des imports externes (G-07-1) : ${problems.join(" ")}`);
  }
}
