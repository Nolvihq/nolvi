import { existsSync, readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join, resolve } from "node:path";

// Garde du build de l'API (G-07-1). esbuild.mjs bundle le code workspace avec `packages: "external"` : chaque paquet npm
// importé reste un import nu, résolu par Node AU RUNTIME depuis le dossier du bundle (apps/api/dist, puis
// apps/api/node_modules, puis node_modules racine). Un paquet que seul un paquet du monorepo déclare n'est pas lié dans
// apps/api/node_modules par pnpm : le bundle échoue alors au démarrage, pas au build. Cette garde lit les imports
// réellement émis (métafile d'esbuild) et refuse le build si l'un d'eux ne se résout pas depuis le bundle.
//
// Partagé par esbuild.mjs et par le harnais UAT (e2e/build-harness.mjs).

const MISSING_CODE = "MODULE_NOT_FOUND";
// `require.resolve` refuse le spécificateur : le paquet existe peut-être (paquet ESM seul, sans condition require ni
// default), ou le sous-chemin n'est pas exporté. Seule la carte `exports` du paquet tranche (cf. isExportedForImport).
// Dans l'autre sens, `require.resolve` qui réussit ne suffit pas non plus : la carte est relue avec les conditions d'import.
const NOT_EXPORTED_CODE = "ERR_PACKAGE_PATH_NOT_EXPORTED";
const WORKSPACE_SCOPE = "@kessel/";
// Conditions actives pour le chargeur ESM d'un bundle (import depuis Node) ; les autres (dev-source, types, require...)
// sont ignorées. Node essaie les clés dans l'ordre de l'objet.
const ACTIVE_CONDITIONS = new Set(["node", "import", "default"]);

/**
 * Sépare un spécificateur nu en nom de paquet (scopé ou non) et sous-chemin ("." ou "./reste").
 *
 * @param {string} specifier
 * @returns {{ name: string, subpath: string }}
 */
function splitSpecifier(specifier) {
  const parts = specifier.split("/");
  const nameLength = specifier.startsWith("@") ? 2 : 1;
  const name = parts.slice(0, nameLength).join("/");
  const rest = parts.slice(nameLength).join("/");
  return { name, subpath: rest === "" ? "." : `./${rest}` };
}

/**
 * Cherche le dossier d'un paquet en remontant les node_modules depuis `fromDir`, comme Node. Ne résout jamais
 * `<nom>/package.json` : ce fichier n'est pas toujours exporté.
 *
 * @param {string} name
 * @param {string} fromDir
 * @returns {string | undefined}
 */
function findPackageDir(name, fromDir) {
  let current = fromDir;
  for (;;) {
    const candidate = join(current, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * Résout une cible de la carte `exports` pour un import : chaîne, tableau (première entrée résoluble) ou objet de
 * conditions (première clé active, dans l'ordre de l'objet). `null` : sous-chemin explicitement exclu.
 *
 * @param {unknown} target
 * @param {string} wildcard partie capturée par le `*` du motif, ou "" sans motif
 * @returns {string | null | undefined} chemin relatif au paquet, null si exclu, undefined si aucune condition active
 */
function resolveExportTarget(target, wildcard) {
  if (typeof target === "string") return target.replaceAll("*", wildcard);
  if (target === null) return null;
  if (Array.isArray(target)) {
    for (const entry of target) {
      const resolved = resolveExportTarget(entry, wildcard);
      if (resolved !== undefined) return resolved;
    }
    return undefined;
  }
  if (typeof target === "object") {
    for (const [condition, value] of Object.entries(target)) {
      if (!ACTIVE_CONDITIONS.has(condition)) continue;
      const resolved = resolveExportTarget(value, wildcard);
      if (resolved !== undefined) return resolved;
    }
  }
  return undefined;
}

/**
 * Choisit l'entrée de la carte `exports` qui couvre `subpath` : la clé exacte, sinon le motif à un seul `*` au plus
 * long préfixe. Une carte sans clé en "." est le raccourci de `{ ".": exports }`.
 *
 * @param {unknown} exportsField champ `exports` du package.json
 * @param {string} subpath "." ou "./reste"
 * @returns {{ target: unknown, wildcard: string } | undefined}
 */
function matchExportEntry(exportsField, subpath) {
  const isSubpathMap =
    typeof exportsField === "object" &&
    exportsField !== null &&
    !Array.isArray(exportsField) &&
    Object.keys(exportsField).some((key) => key.startsWith("."));
  const map = isSubpathMap ? exportsField : { ".": exportsField };

  if (Object.hasOwn(map, subpath)) return { target: map[subpath], wildcard: "" };

  let best;
  let bestPrefixLength = -1;
  for (const key of Object.keys(map)) {
    if (key.split("*").length !== 2) continue;
    const [prefix, suffix] = key.split("*");
    const fits =
      subpath.length >= prefix.length + suffix.length && subpath.startsWith(prefix) && subpath.endsWith(suffix);
    if (fits && prefix.length > bestPrefixLength) {
      bestPrefixLength = prefix.length;
      best = { target: map[key], wildcard: subpath.slice(prefix.length, subpath.length - suffix.length) };
    }
  }
  return best;
}

/**
 * @param {string} packageDir
 * @returns {{ exports?: unknown }}
 */
function readManifest(packageDir) {
  return JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
}

/**
 * Vrai si le paquet déclare un champ `exports`. Sans lui, require.resolve et le chargeur ESM résolvent pareil (main,
 * index) ; avec lui, les conditions diffèrent (require d'un côté, import de l'autre).
 *
 * @param {string} specifier
 * @param {string} fromDir
 * @returns {boolean}
 */
function declaresExportsMap(specifier, fromDir) {
  const packageDir = findPackageDir(splitSpecifier(specifier).name, fromDir);
  return packageDir !== undefined && readManifest(packageDir).exports !== undefined;
}

/**
 * Vrai si la carte `exports` du paquet donne à `specifier` une cible d'import (condition node, import ou default) dont
 * le fichier existe. Faux : sous-chemin non exporté, cible exclue ou fichier absent.
 *
 * @param {string} specifier spécificateur nu, sous-chemin compris
 * @param {string} fromDir dossier du bundle, point de départ de la recherche du paquet
 * @returns {boolean}
 */
function isExportedForImport(specifier, fromDir) {
  const { name, subpath } = splitSpecifier(specifier);
  const packageDir = findPackageDir(name, fromDir);
  if (packageDir === undefined) return false;
  const manifest = readManifest(packageDir);
  if (manifest.exports === undefined) return false;
  const entry = matchExportEntry(manifest.exports, subpath);
  if (entry === undefined) return false;
  const target = resolveExportTarget(entry.target, entry.wildcard);
  if (typeof target !== "string" || !target.startsWith("./")) return false;
  return existsSync(join(packageDir, target));
}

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
  const notExported = [];
  for (const specifier of externals) {
    if (specifier.startsWith(WORKSPACE_SCOPE)) {
      workspaceLeft.push(specifier);
      continue;
    }
    try {
      requireFromBundle.resolve(specifier);
      // WR-02 : require.resolve applique la condition `require`, le bundle est ESM (`import`). Sous une carte exports,
      // seules les conditions d'import décident : un paquet qui n'exporte que `require` échouerait au runtime.
      if (declaresExportsMap(specifier, dirname(bundlePath)) && !isExportedForImport(specifier, dirname(bundlePath))) {
        notExported.push(specifier);
      }
    } catch (error) {
      if (error?.code === NOT_EXPORTED_CODE) {
        if (!isExportedForImport(specifier, dirname(bundlePath))) notExported.push(specifier);
        continue;
      }
      if (error?.code !== MISSING_CODE) throw error;
      missing.push(specifier);
    }
  }

  const problems = [];
  if (missing.length > 0) {
    problems.push(
      `le bundle ${outfile} importe des paquets que Node ne trouvera pas depuis son dossier : ${missing.sort().join(", ")}. ` +
        "Déclarer chacun dans apps/api/package.json (règle de .npmrc : apps/api déclare les dépendances d'exécution des " +
        "paquets qu'il inline), à la même version que le paquet du monorepo qui le déclare " +
        "(convention vérifiée par tests/api-dependency-pins.spec.ts).",
    );
  }
  if (notExported.length > 0) {
    problems.push(
      `le bundle ${outfile} importe des sous-chemins que la version installée n'exporte pas pour un import : ` +
        `${notExported.sort().join(", ")}. ` +
        "Le paquet est présent, mais sa carte `exports` n'a pas ce sous-chemin, ne l'expose que pour `require` (aucune condition " +
        "import, node ou default), ou son fichier cible manque " +
        "(dérive de version après mise à jour, ou faute de frappe).",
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
