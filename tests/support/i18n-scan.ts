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

// --- Détecteur de français en dur ---------------------------------------------------------------------------------

export interface Candidate {
  readonly line: number;
  readonly text: string;
}

const FRENCH_ACCENT = /[àâäçéèêëîïôöùûüÿœ]/i;

// Mots-outils français sans équivalent anglais courant (liste de la recherche 06-RESEARCH, Part B, garde 5).
const STOP_WORDS: ReadonlySet<string> = new Set([
  ...["le", "la", "les", "des", "du", "un", "une", "et", "ou", "pour", "avec", "sans", "dans", "sur", "pas", "est"],
  ...["vous", "votre", "vos", "cette", "aucun", "aucune", "nouveau", "nouvelle", "ajouter", "supprimer", "modifier"],
  ...["annuler", "enregistrer", "valider", "envoyer", "retour", "erreur", "chargement", "impossible", "oui", "non"],
]);

// Mots de domaine ou de message propres au français : comptent comme du français où qu'ils soient dans un texte
// (sans casse), ce qui attrape « Facture introuvable. » que ni accent ni mot-outil ne trahissent.
const FRENCH_WORDS: ReadonlySet<string> = new Set([
  ...["projet", "projets", "devis", "facture", "factures", "acompte", "acomptes", "solde", "avoir", "avoirs"],
  ...["brouillon", "brouillons", "titre", "montant", "montants", "prix", "tarif", "tarifs", "statut", "paiement"],
  ...["paiements", "retard", "equipe", "equipes", "connexion", "inscription", "abonnement", "echeance", "echeances"],
  ...["remise", "remises", "emetteur", "destinataire", "numero", "adresse", "ville", "pays", "telephone"],
  ...["introuvable", "invalide", "obligatoire", "inconnu", "inconnue", "requis", "requise"],
]);

// Libellés exacts, ambigus ou composés, qui ne sont du français que s'ils forment tout le texte (« Budget », « Total HT »).
const EXACT_COGNATES: ReadonlySet<string> = new Set([
  ...["Budget", "Email", "TVA", "Heures", "Lignes", "Sous-total", "Total HT", "Total TTC", "Heures facturables"],
  ...["Tableau de bord", "Mot de passe", "Reste a payer"],
]);

// Chaîne qui ressemble à une clé, un chemin, une URL ou un identifiant : pas du texte affiché.
export const isKeyShaped = (text: string): boolean => /^[\w.:/@#-]+$/.test(text);

export const isIgnoredLine = (line: string): boolean => /i18n-ignore:|logger\.|Logger|console\./.test(line);

// Inversion verbe-pronom (« Voulez-vous ») : le trait d'union ne doit pas cacher le pronom, sans casser « non-empty ».
const HYPHEN_PRONOUN = /-(vous|nous|moi|toi|lui)$/;

function hasFrenchWord(text: string): boolean {
  return text
    .toLowerCase()
    .split(/[^\p{L}-]+/u)
    .map((word) => word.replace(/^-+|-+$/g, ""))
    .some((word) => STOP_WORDS.has(word) || FRENCH_WORDS.has(word) || HYPHEN_PRONOUN.test(word));
}

// Texte qui est du français affiché : libellé exact, ou (hors forme de clé) lettre accentuée, mot-outil ou mot de domaine.
export function isFrenchCandidate(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  if (EXACT_COGNATES.has(trimmed)) return true;
  // Mot capitalisé seul (« Brouillon ») : de forme clé mais libellé affiché ; en minuscules (valeur d'énumération) il passe.
  if (/^[A-Z][a-z]+$/.test(trimmed) && FRENCH_WORDS.has(trimmed.toLowerCase())) return true;
  if (isKeyShaped(trimmed)) return false;
  return FRENCH_ACCENT.test(trimmed) || hasFrenchWord(trimmed);
}

const FRENCH_LOCALE_TAG = /^fr-FR$/;

// Chaîne qui n'est pas du texte affiché : specifier d'import, require, type littéral, nom de propriété.
function isModuleReference(node: ts.StringLiteral): boolean {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)) return true;
  if (ts.isLiteralTypeNode(parent)) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isCallExpression(parent)) {
    return parent.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(parent.expression) && parent.expression.text === "require");
  }
  return false;
}

// Chaînes littérales (guillemets, gabarits) et nœuds texte JSX sous un nœud, avec leur ligne.
function collectCandidates(file: ts.SourceFile, root: ts.Node): Candidate[] {
  const found: Candidate[] = [];
  const push = (position: number, text: string): void => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean.length >= 2) found.push({ line: file.getLineAndCharacterOfPosition(position).line + 1, text: clean });
  };
  visit(root, (node) => {
    if (ts.isStringLiteral(node)) {
      if (!isModuleReference(node)) push(node.getStart(file), node.text);
    } else if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      push(node.getStart(file), node.text);
    } else if (ts.isJsxText(node)) {
      push(node.pos + (node.text.length - node.text.trimStart().length), node.text);
    }
  });
  return found;
}

export function extractCandidates(source: string): Candidate[] {
  const file = parseSource(source);
  return collectCandidates(file, file);
}

// Une ligne est ignorée par son propre marqueur, ou par un commentaire de marqueur seul sur la ligne précédente.
function isIgnoredAt(lines: readonly string[], line: number): boolean {
  if (isIgnoredLine(lines[line - 1] ?? "")) return true;
  const previous = lines[line - 2] ?? "";
  return /^\s*(\/\/|\{\/\*)/.test(previous) && previous.includes("i18n-ignore:");
}

export interface FrenchOptions {
  // Le tag de locale « fr-FR » n'est toléré que dans les fichiers de formatage.
  readonly allowFrenchLocaleTag?: boolean;
}

// Textes affichables en français dans un fichier (tous les candidats), hors lignes ignorées.
export function findHardcodedFrench(source: string, options: FrenchOptions = {}): Candidate[] {
  const lines = source.split(/\r?\n/);
  return extractCandidates(source).filter(({ line, text }) => {
    if (isIgnoredAt(lines, line)) return false;
    if (FRENCH_LOCALE_TAG.test(text)) return !options.allowFrenchLocaleTag;
    return isFrenchCandidate(text);
  });
}

export interface ThrownError {
  readonly line: number;
  readonly text: string;
  readonly hasI18nKey: boolean;
  readonly literals: readonly Candidate[];
  readonly constants: readonly string[];
}

const UPPER_SNAKE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const isErrorClass = (name: string): boolean => /Exception$/.test(name) || name === "APIError";

// Erreurs HTTP construites (« new XxxException(...) », « new APIError(...) »), quelle que soit l'instruction qui les
// porte. Une Error simple est exclue : Nest la renvoie en 500 générique, son texte n'atteint jamais un utilisateur.
export function throwStatements(source: string): ThrownError[] {
  const file = parseSource(source);
  const found: ThrownError[] = [];
  visit(file, (node) => {
    if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || !isErrorClass(node.expression.text)) return;
    const constants: string[] = [];
    visit(node, (inner) => {
      if (!ts.isIdentifier(inner) || !UPPER_SNAKE.test(inner.text)) return;
      const parent = inner.parent;
      // Membre de HttpStatus (HttpStatus.NOT_FOUND) : un code, pas un message.
      if (ts.isPropertyAccessExpression(parent) && parent.name === inner && parent.expression.getText(file) === "HttpStatus") return;
      const member = ts.isPropertyAccessExpression(parent) && parent.expression === inner ? parent : null;
      // Valeur de la propriété « code » (EINVOICE_ERROR_CODE.X) : un code machine, jamais un message affiché.
      let owner = parent;
      while (ts.isPropertyAccessExpression(owner)) owner = owner.parent;
      if (ts.isPropertyAssignment(owner) && owner.name.getText(file) === "code") return;
      constants.push(member ? member.getText(file) : inner.text);
    });
    const text = node.getText(file);
    found.push({
      line: lineOf(file, node),
      text,
      hasI18nKey: text.includes("i18nKey"),
      literals: collectCandidates(file, node).filter(({ text: literal }) => isFrenchCandidate(literal)),
      constants,
    });
  });
  return found;
}

// Erreurs HTTP dont le message est du français ou une constante de message, sans clé i18nKey.
export function findServerViolations(source: string): Candidate[] {
  const lines = source.split(/\r?\n/);
  return throwStatements(source)
    .filter((error) => !error.hasI18nKey && (error.literals.length > 0 || error.constants.length > 0) && !isIgnoredAt(lines, error.line))
    .map((error) => ({ line: error.line, text: error.literals[0]?.text ?? error.constants[0] ?? error.text }));
}

// --- Cibles de balayage et exclusions ---------------------------------------------------------------------------------

export interface Exclusion {
  readonly reason: string;
  readonly matches: (path: string) => boolean;
}

// Exclusions centralisées ici (propriété de 06-15 et 06-45) : une raison par entrée. Les plans de zone n'ajoutent aucune
// exclusion, ils posent un marqueur « i18n-ignore: raison » visible en revue (D-22).
export const EXCLUSIONS: readonly Exclusion[] = [
  {
    reason: "texte opérateur hors I18N-01 (A-B10) : configuration, CLI, amorçage et migration de l'API",
    matches: (path) => /^apps\/api\/src\/(config\/|cli\/|cli\.ts$|db-bootstrap\.ts$|migrate-entrypoint\.ts$)/.test(path),
  },
  { reason: "dictionnaire bilingue par conception (A-B11), la parité est portée par le typage", matches: (path) => path.endsWith(".i18n.ts") },
  {
    reason: "dictionnaire bilingue par conception (A-B11) : messages et gabarits légaux de l'API",
    matches: (path) => path === "apps/api/src/mail/templates/messages.ts" || path.startsWith("apps/api/src/legal/templates/"),
  },
  {
    reason: "aides et fixtures de test, jamais affichées",
    matches: (path) =>
      /(^|\/)(test-helpers|test-utils|testing|fixtures|__mocks__)\//.test(path) ||
      /(^|\/)(test-setup|test-app|test-cert)\.ts$/.test(path) ||
      /\.(fixture|mock)s?\.ts$/.test(path),
  },
  { reason: "déclarations de types, aucun texte exécuté", matches: (path) => path.endsWith(".d.ts") },
];

export const exclusionReason = (path: string): string | null => EXCLUSIONS.find((entry) => entry.matches(path))?.reason ?? null;

export type ScanFamily = "ui" | "serveur-exceptions" | "serveur-texte";

export interface ScanTarget {
  readonly family: ScanFamily;
  readonly path: string;
}

// Seuls fichiers où le tag de locale « fr-FR » reste permis (formatage).
export const LOCALE_TAG_ALLOWED: readonly string[] = [
  "apps/web/src/shared/lib/format.ts",
  "apps/portal/src/shared/lib/format.ts",
  "apps/api/src/mail/templates/mail-helpers.ts",
];

// Textes serveur hors gabarits de mails et MCP : PDF et exports, tous les candidats sont du texte visible ou envoyé.
const SERVER_TEXT_FILES: readonly string[] = [
  "packages/invoicing/src/invoice-template.ts",
  "packages/proposals/src/pdf-template.ts",
  "apps/api/src/profitability/exports.service.ts",
  "apps/api/src/data-exports/export-manifest.ts",
];

const isSourceFile = (path: string): boolean => /\.tsx?$/.test(path) && !isSpec(path);

// Dossier de regroupement des comptes : apps/<app>/src/<dossier> ou packages/<paquet>.
export function folderOf(path: string): string {
  const parts = path.split("/");
  return parts[0] === "packages" ? parts.slice(0, 2).join("/") : parts.slice(0, 4).join("/");
}

export function scanTargets(): ScanTarget[] {
  const keep = (path: string): boolean => exclusionReason(path) === null;
  const ui = ["apps/web/src", "apps/portal/src"].flatMap((dir) => listFiles(dir, isSourceFile)).filter(keep);
  const serverText = [
    ...listFiles("apps/api/src/mail/templates", isSourceFile),
    ...listFiles("apps/api/src/mcp", isSourceFile),
    ...SERVER_TEXT_FILES.filter((path) => fileExists(path)),
  ].filter(keep);
  const textSet = new Set(serverText);
  const packageSources = listFiles("packages", (path) => /^packages\/[^/]+\/src\//.test(path) && isSourceFile(path));
  const exceptions = [...listFiles("apps/api/src", isSourceFile), ...packageSources].filter((path) => keep(path) && !textSet.has(path));
  return [
    ...ui.map((path): ScanTarget => ({ family: "ui", path })),
    ...exceptions.map((path): ScanTarget => ({ family: "serveur-exceptions", path })),
    ...serverText.map((path): ScanTarget => ({ family: "serveur-texte", path })),
  ];
}
