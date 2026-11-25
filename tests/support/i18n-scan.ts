import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Scanner partagé des gardes i18n (I18N-01, D-22). Ce n'est pas un spec (le projet root ne collecte que
// tests/**/*.spec.ts) : il ne doit jamais importer un spec, sinon les tests de ce spec seraient enregistrés deux fois.
// Lecture du système de fichiers seulement : aucune base, aucun réseau, aucune exécution du code scanné.

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const toPosix = (path: string): string => path.split("\\").join("/");

// --- Fichiers ---------------------------------------------------------------------------------------------------

// Liste récursive de `dir` (chemin relatif au dépôt) : chemins relatifs au dépôt, séparateurs « / » sur tous les OS.
export function listFiles(dir: string, accept: (path: string) => boolean): string[] {
  const absolute = join(ROOT, dir);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", "coverage", "dist"].includes(entry.name) || entry.name.startsWith(".git")) return [];
    const child = `${toPosix(dir)}/${entry.name}`;
    if (entry.isDirectory()) return listFiles(child, accept);
    return accept(child) ? [child] : [];
  });
}

export const isSpec = (path: string): boolean => /\.(spec\.tsx?|e2e-spec\.ts)$/.test(path);

// Teste la forme posix : un chemin Windows en « \ » ne doit pas faire passer la garde à vide (pitfall 2).
export const isLocaleJson = (path: string): boolean => path.endsWith(".json") && /\/locales\//.test(toPosix(path));

export const fileExists = (path: string): boolean => existsSync(join(ROOT, path));

export const readText = (path: string): string => readFileSync(join(ROOT, path), "utf8");

export const readJson = (path: string): unknown => JSON.parse(readText(path));

export const relativeToRoot = (absolute: string): string => toPosix(relative(ROOT, absolute));

// --- Catalogues -------------------------------------------------------------------------------------------------

export type CatalogueRoot = "web" | "portal" | "api";

export const CATALOGUE_ROOTS: Readonly<Record<CatalogueRoot, string>> = {
  web: "apps/web/src/locales",
  portal: "apps/portal/src/locales",
  api: "apps/api/src/i18n",
};

export const CATALOGUE_LANGS = ["fr", "en"] as const;
export type CatalogueLang = (typeof CATALOGUE_LANGS)[number];

// Noms de namespaces (fichiers sans « .json ») d'une langue d'un catalogue, triés.
export function catalogueNamespaces(root: CatalogueRoot, lang: CatalogueLang): string[] {
  return listFiles(`${CATALOGUE_ROOTS[root]}/${lang}`, (path) => path.endsWith(".json"))
    .map((path) => path.slice(path.lastIndexOf("/") + 1, -".json".length))
    .sort();
}

export const cataloguePath = (root: CatalogueRoot, lang: CatalogueLang, namespace: string): string =>
  `${CATALOGUE_ROOTS[root]}/${lang}/${namespace}.json`;

// Clés de la liste d'exceptions d'un fichier EN (accents français légitimes, ex. le nom de la langue).
const IGNORE_KEY = "_i18n_ignore";

// Chemins pointés des feuilles texte (les tableaux de textes ajoutent leur indice). `_i18n_ignore` est ignoré au niveau racine.
export function flattenKeys(json: unknown, prefix = ""): string[] {
  if (typeof json === "string") return [prefix];
  if (Array.isArray(json)) return json.flatMap((item, index) => flattenKeys(item, prefix ? `${prefix}.${index}` : `${index}`));
  if (json && typeof json === "object") {
    return Object.entries(json).flatMap(([key, value]) => {
      if (!prefix && key === IGNORE_KEY) return [];
      return flattenKeys(value, prefix ? `${prefix}.${key}` : key);
    });
  }
  return [];
}

export function ignoredKeys(json: unknown): string[] {
  const list = json && typeof json === "object" ? (json as Record<string, unknown>)[IGNORE_KEY] : undefined;
  return Array.isArray(list) ? list.filter((key): key is string => typeof key === "string") : [];
}

// Valeur texte à un chemin pointé, undefined si absente ou non texte.
export function valueAt(json: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, segment) => {
    if (node && typeof node === "object") return (node as Record<string, unknown>)[segment];
    return undefined;
  }, json);
}

// Marqueurs d'interpolation d'une valeur, triés : « {{name}} » (i18next, formats « {{n, number}} » et « {{- n}} »
// ramenés au nom) et « {name} » (accolade simple).
export function placeholders(value: string): string[] {
  const double = [...value.matchAll(/\{\{\s*-?\s*([\w.$]+)[^}]*\}\}/g)].map((match) => `{{${match[1]}}}`);
  const single = [...value.matchAll(/(?<!\{)\{([\w.$]+)\}(?!\})/g)].map((match) => `{${match[1]}}`);
  return [...new Set([...double, ...single])].sort();
}

// --- Périmètre des runs ciblés (plans de zone en parallèle sur le même arbre) ----------------------------------------

// I18N_SCOPE : préfixes (dossier ou fichier) relatifs au dépôt, séparés par des virgules. null = aucun périmètre.
export function scopePrefixes(env: string | undefined = process.env.I18N_SCOPE): string[] | null {
  if (env === undefined || env.trim() === "") return null;
  return env
    .split(",")
    .map((prefix) => toPosix(prefix.trim()).replace(/^\.\//, "").replace(/\/+$/, ""))
    .filter((prefix) => prefix !== "");
}

export const isInScope = (path: string, prefixes: readonly string[]): boolean =>
  prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

export interface NamespacePair {
  readonly root: CatalogueRoot;
  readonly namespace: string;
}

// I18N_NAMESPACES : « <racine>/<namespace> » séparés par des virgules (racine web, portal ou api). null = aucun filtre.
export function namespaceSelection(env: string | undefined = process.env.I18N_NAMESPACES): NamespacePair[] | null {
  if (env === undefined || env.trim() === "") return null;
  return env
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [root, namespace, ...rest] = entry.split("/");
      if (!root || !(root in CATALOGUE_ROOTS) || !namespace || rest.length > 0) {
        throw new Error(`I18N_NAMESPACES : entrée « ${entry} » invalide (attendu <web|portal|api>/<namespace>)`);
      }
      return { root: root as CatalogueRoot, namespace };
    });
}

export const namespaceFiles = (selection: readonly NamespacePair[]): string[] =>
  selection.flatMap(({ root, namespace }) => CATALOGUE_LANGS.map((lang) => cataloguePath(root, lang, namespace)));

// --- Analyse du code source (AST TypeScript) ----------------------------------------------------------------------
// L'AST plutôt que des regex : une apostrophe dans du texte JSX ou un « // » dans une chaîne ne décalent pas la lecture,
// et les commentaires ne sont jamais pris pour du code.

export interface Located {
  readonly line: number;
  readonly key: string;
}

export function parseSource(source: string): ts.SourceFile {
  return ts.createSourceFile("scan.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

export const lineOf = (file: ts.SourceFile, node: ts.Node): number =>
  file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;

export function visit(node: ts.Node, callback: (node: ts.Node) => void): void {
  callback(node);
  ts.forEachChild(node, (child) => visit(child, callback));
}

// Texte d'un littéral sans interpolation (chaîne ou gabarit simple), sinon undefined.
export function literalText(node: ts.Node | undefined): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

const calleeName = (call: ts.CallExpression): string =>
  ts.isIdentifier(call.expression)
    ? call.expression.text
    : ts.isPropertyAccessExpression(call.expression)
      ? `${ts.isIdentifier(call.expression.expression) ? call.expression.expression.text : ""}.${call.expression.name.text}`
      : "";

// Clés littérales du web et du portail : premier argument de t() ou i18n.t(), attribut i18nKey d'un <Trans>.
export function findTranslationKeys(source: string): Located[] {
  const file = parseSource(source);
  const found: Located[] = [];
  visit(file, (node) => {
    if (ts.isCallExpression(node) && ["t", "i18n.t", "i18next.t"].includes(calleeName(node))) {
      const key = literalText(node.arguments[0]);
      if (key !== undefined) found.push({ line: lineOf(file, node), key });
    } else if (ts.isJsxAttribute(node) && node.name.getText(file) === "i18nKey" && node.initializer) {
      const key = literalText(ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer);
      if (key !== undefined) found.push({ line: lineOf(file, node), key });
    }
  });
  return found;
}

export const extractTranslationKeys = (source: string): string[] => findTranslationKeys(source).map(({ key }) => key);

// Clés littérales de l'API : propriété i18nKey, premier argument de .translate() et de i18nValidationMessage().
export function findApiKeys(source: string): Located[] {
  const file = parseSource(source);
  const found: Located[] = [];
  visit(file, (node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === "i18nKey") {
      const key = literalText(node.initializer);
      if (key !== undefined) found.push({ line: lineOf(file, node), key });
    } else if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (name.endsWith(".translate") || name === "i18nValidationMessage") {
        const key = literalText(node.arguments[0]);
        if (key !== undefined) found.push({ line: lineOf(file, node), key });
      }
    }
  });
  return found;
}

export const extractApiKeys = (source: string): string[] => findApiKeys(source).map(({ key }) => key);

// « ns:chemin.pointé » : l'espace de noms est obligatoire côté web et portail.
export function splitWebKey(key: string): { namespace: string; path: string } | null {
  const index = key.indexOf(":");
  return index > 0 && index < key.length - 1 ? { namespace: key.slice(0, index), path: key.slice(index + 1) } : null;
}

// « fichier.chemin.pointé » : le premier segment nomme le fichier du catalogue API, le reste est le chemin dedans.
export function splitApiKey(key: string): { file: string; path: string } | null {
  const index = key.indexOf(".");
  return index > 0 && index < key.length - 1 ? { file: key.slice(0, index), path: key.slice(index + 1) } : null;
}

// Vrai si le chemin existe tel quel ou par ses formes plurielles _one et _other (i18next).
export function hasKey(json: unknown, path: string): boolean {
  if (valueAt(json, path) !== undefined) return true;
  return valueAt(json, `${path}_one`) !== undefined && valueAt(json, `${path}_other`) !== undefined;
}
