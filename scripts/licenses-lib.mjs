// Politique de licences et rendu des mentions tierces (phase 1 v1.4, OSS-07, D-09).
// Bibliothèque pure (builtins Node uniquement) : le CLI scripts/licenses-audit.mjs lui fournit les inventaires.

// --- Politique -------------------------------------------------------------------------------------------------------
// Les identifiants sont comparés sans casse, en entier : jamais de recherche de sous-chaîne.
// GPL et AGPL comme seule option sont refusées exprès, pas parce que le coeur AGPL-3.0 ne pourrait pas les recevoir :
// on garde ouverte la future licence propriétaire /ee (D-13). MPL-2.0 et LGPL restent permises pour des paquets
// non modifiés, utilisés dynamiquement (npm, pip) et cités dans THIRD_PARTY_NOTICES.
const ALLOWED_LICENSES = [
  // Permissives courantes.
  "MIT",
  "MIT-0",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "Apache-2.0",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "Zlib",
  "Python-2.0",
  "PSF-2.0",
  "Unicode-DFS-2016",
  "Unicode-3.0",
  "MIT-CMU",
  "HPND",
  "PostgreSQL",
  "WTFPL",
  // Domaine public déclaré sans texte SPDX (iso4217) : aucune obligation, accepté seulement via une surcharge nommée.
  "LicenseRef-Public-Domain",
  // Données (caniuse-lite, dev uniquement) : attribution requise, notée dans THIRD_PARTY_NOTICES.
  "CC-BY-4.0",
  // Copyleft de fichier : permis tel quel, sans modification.
  "MPL-2.0",
  // Copyleft de bibliothèque : permis en usage dynamique via un gestionnaire de paquets, avec mention.
  "LGPL-2.0-or-later",
  "LGPL-2.1-only",
  "LGPL-2.1-or-later",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
];

// Exceptions `A WITH B` autorisées, cherchées en entier. Une exception non listée est refusée (la licence nue peut être
// permissive, l'exception change la portée : on ne la déduit pas).
const ALLOWED_WITH = ["Apache-2.0 WITH LLVM-exception"];

// Préfixes refusés quand la licence est la seule option (GPL-, AGPL-), plus les licences non libres ou à usage restreint.
const DENIED_PREFIXES = ["GPL-", "AGPL-", "SSPL", "BUSL", "CC-BY-NC", "UNLICENSED"];

export const POLICY = Object.freeze({ allowed: ALLOWED_LICENSES, allowedWith: ALLOWED_WITH, deniedPrefixes: DENIED_PREFIXES });

// Graphies non SPDX vues dans les métadonnées, ramenées à l'identifiant SPDX pour la comparaison seulement.
const NORMALIZATION = new Map([
  ["apache 2.0", "Apache-2.0"], // graphie fréquente des anciens package.json
  ["apache license 2.0", "Apache-2.0"], // idem, avec le mot License
  ["apache license, version 2.0", "Apache-2.0"], // intitulé de la licence copié tel quel
  ["bsd", "BSD-3-Clause"], // « BSD » seul : variantes permissives à 2 ou 3 clauses (la 4e clause est exclue par l'usage)
  ["bsd license", "BSD-3-Clause"], // classifier PyPI « License :: OSI Approved :: BSD License »
  ["mit license", "MIT"], // champ License de nombreux paquets Python
  ["mpl 2.0", "MPL-2.0"], // graphie courte
]);

// Les suffixes SPDX dépréciés « + » et nu pour la LGPL : « LGPL-2.1+ » est « -or-later », « LGPL-2.1 » est « -only ».
function normalizeIdentifier(raw) {
  const id = raw.trim().replace(/\s+/g, " ");
  const known = NORMALIZATION.get(id.toLowerCase());
  if (known) return known;
  const lgplPlus = /^(LGPL-\d\.\d)\+$/i.exec(id);
  if (lgplPlus) return `${lgplPlus[1]}-or-later`;
  const lgplBare = /^(LGPL-(?:2\.1|3\.0))$/i.exec(id);
  if (lgplBare) return `${lgplBare[1]}-only`;
  return id;
}

const ALLOWED_SET = new Set(ALLOWED_LICENSES.map((id) => id.toLowerCase()));
const ALLOWED_WITH_SET = new Set(ALLOWED_WITH.map((id) => id.toLowerCase()));

const UNKNOWN_VERDICT = (detail) => ({ allowed: false, reason: `unknown licence${detail ? `: ${detail}` : ""}` });

function evaluateIdentifier(raw) {
  const id = normalizeIdentifier(raw);
  const lower = id.toLowerCase();
  if (ALLOWED_SET.has(lower)) return { allowed: true, reason: `allowed: ${id}` };
  if (DENIED_PREFIXES.some((prefix) => lower.startsWith(prefix.toLowerCase()))) {
    return { allowed: false, reason: `denied: ${id}` };
  }
  return UNKNOWN_VERDICT(id);
}

// --- Évaluateur d'expressions SPDX -----------------------------------------------------------------------------------
// Grammaire : or := and ("OR" and)* ; and := primary ("AND" primary)* ; primary := "(" or ")" | id ("WITH" id)?
// Priorité : WITH, puis AND, puis OR. Les opérateurs s'écrivent en majuscules (norme SPDX) ; un identifiant est la suite
// de mots entre deux opérateurs, ce qui couvre « Apache License 2.0 ».
const OPERATORS = new Set(["AND", "OR", "WITH"]);

function tokenize(expression) {
  const tokens = [];
  const words = expression.replace(/\(/g, " ( ").replace(/\)/g, " ) ").split(/\s+/).filter(Boolean);
  let current = [];
  const flush = () => {
    if (current.length > 0) tokens.push({ type: "id", value: current.join(" ") });
    current = [];
  };
  for (const word of words) {
    if (word === "(" || word === ")") {
      flush();
      tokens.push({ type: word });
    } else if (OPERATORS.has(word)) {
      flush();
      tokens.push({ type: word });
    } else {
      current.push(word);
    }
  }
  flush();
  return tokens;
}

class ParseError extends Error {}

function combineOr(left, right) {
  if (left.allowed || right.allowed) return { allowed: true, reason: [left, right].find((v) => v.allowed).reason };
  return { allowed: false, reason: `${left.reason}; ${right.reason}` };
}

function combineAnd(left, right) {
  if (!left.allowed) return left;
  if (!right.allowed) return right;
  return { allowed: true, reason: `${left.reason}; ${right.reason}` };
}

function parseExpression(tokens) {
  let position = 0;
  const peek = () => tokens[position]?.type;

  function parsePrimary() {
    const token = tokens[position];
    if (!token) throw new ParseError("unexpected end of expression");
    if (token.type === "(") {
      position += 1;
      const inner = parseOr();
      if (peek() !== ")") throw new ParseError("missing closing parenthesis");
      position += 1;
      return inner;
    }
    if (token.type !== "id") throw new ParseError(`unexpected ${token.type}`);
    position += 1;
    if (peek() === "WITH") {
      position += 1;
      const exception = tokens[position];
      if (exception?.type !== "id") throw new ParseError("WITH needs an exception identifier");
      position += 1;
      const whole = `${normalizeIdentifier(token.value)} WITH ${exception.value.trim()}`;
      return ALLOWED_WITH_SET.has(whole.toLowerCase())
        ? { allowed: true, reason: `allowed: ${whole}` }
        : { allowed: false, reason: `denied: ${whole} (exception not listed)` };
    }
    return evaluateIdentifier(token.value);
  }

  function parseAnd() {
    let result = parsePrimary();
    while (peek() === "AND") {
      position += 1;
      result = combineAnd(result, parsePrimary());
    }
    return result;
  }

  function parseOr() {
    let result = parseAnd();
    while (peek() === "OR") {
      position += 1;
      result = combineOr(result, parseAnd());
    }
    return result;
  }

  const verdict = parseOr();
  if (position < tokens.length) throw new ParseError(`unexpected ${tokens[position].type}`);
  return verdict;
}

/**
 * Évalue une expression de licence contre la politique.
 * @param {string | undefined | null} expression
 * @returns {{ allowed: boolean, reason: string }}
 */
export function evaluateExpression(expression) {
  const text = (expression ?? "").trim();
  if (text === "" || text.toLowerCase() === "unknown") return UNKNOWN_VERDICT("empty or unknown");
  try {
    return parseExpression(tokenize(text));
  } catch (error) {
    if (error instanceof ParseError) return { allowed: false, reason: `unknown licence: unparsable expression (${error.message})` };
    throw error;
  }
}

// --- Surcharges ------------------------------------------------------------------------------------------------------
// Une surcharge remplace la licence déclarée quand les métadonnées sont absentes ou fausses. Elle exige une raison et une
// source : sans elles le chargement du module échoue (T-01-12).
export function validateOverrides(overrides) {
  for (const [name, entry] of Object.entries(overrides)) {
    for (const field of ["license", "reason", "source"]) {
      if (typeof entry?.[field] !== "string" || entry[field].trim() === "") {
        throw new Error(`override "${name}": missing ${field}`);
      }
    }
  }
  return overrides;
}

// Clés en minuscules. saxonche : le paquet PyPI n'a aucune métadonnée de licence, Saxonica documente SaxonC-HE sous
// MPL-2.0 (page produit relue le 2026-11-29). iso4217 (dépendance de factur-x 7) : classifier « License :: Public Domain »
// sans identifiant SPDX, le fichier LICENSE du dépôt dit seulement « Distributed under Public Domain » (relu le 2026-11-30).
export const OVERRIDES = validateOverrides({
  saxonche: {
    license: "MPL-2.0",
    reason: "PyPI metadata carries no licence field; Saxonica documents SaxonC-HE (the saxonche wheel) as MPL-2.0",
    source: "https://www.saxonica.com/saxon-c/index.xml",
  },
  iso4217: {
    license: "LicenseRef-Public-Domain",
    reason: "PyPI classifier is 'License :: Public Domain' with no SPDX id; the repository LICENSE reads 'Distributed under Public Domain'",
    source: "https://github.com/dahlia/iso4217/blob/main/LICENSE",
  },
});

/**
 * Licence effective d'un paquet : la surcharge gagne sur la déclaration.
 * @param {string} name
 * @param {string | undefined} declared
 * @param {Record<string, { license: string }>} [overrides]
 * @returns {string}
 */
export function effectiveLicense(name, declared, overrides = OVERRIDES) {
  return (overrides[name] ?? overrides[name.toLowerCase()])?.license ?? declared ?? "";
}

// --- Python ----------------------------------------------------------------------------------------------------------
// Classifiers PyPI vus dans l'inventaire de l'image Factur-X, plus les copyleft usuels pour qu'ils soient refusés
// nommément. Un classifier absent de la table donne « Unknown » : refusé tant qu'une surcharge ne le couvre pas.
const PYTHON_CLASSIFIERS = new Map([
  ["License :: OSI Approved :: MIT License", "MIT"],
  ["License :: OSI Approved :: BSD License", "BSD"], // 2 ou 3 clauses : les deux sont permises
  ["License :: OSI Approved :: Apache Software License", "Apache-2.0"],
  ["License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)", "MPL-2.0"],
  ["License :: OSI Approved :: Mozilla Public License 1.1 (MPL 1.1)", "MPL-1.1"],
  ["License :: OSI Approved :: ISC License (ISCL)", "ISC"],
  ["License :: OSI Approved :: Python Software Foundation License", "PSF-2.0"],
  ["License :: OSI Approved :: GNU Lesser General Public License v2 or later (LGPLv2+)", "LGPL-2.0-or-later"],
  ["License :: OSI Approved :: GNU Lesser General Public License v3 or later (LGPLv3+)", "LGPL-3.0-or-later"],
  ["License :: OSI Approved :: GNU General Public License v2 or later (GPLv2+)", "GPL-2.0-or-later"],
  ["License :: OSI Approved :: GNU General Public License v2 (GPLv2)", "GPL-2.0-only"],
  ["License :: OSI Approved :: GNU General Public License v3 (GPLv3)", "GPL-3.0-only"],
  ["License :: OSI Approved :: GNU General Public License v3 or later (GPLv3+)", "GPL-3.0-or-later"],
  ["License :: OSI Approved :: GNU Affero General Public License v3", "AGPL-3.0-only"],
  ["License :: OSI Approved :: GNU Affero General Public License v3 or later (AGPLv3+)", "AGPL-3.0-or-later"],
]);

/**
 * Licence d'une distribution Python, en expression SPDX. Ordre : surcharge, License-Expression (PEP 639), classifiers
 * (plusieurs classifiers connus se lisent comme des alternatives, donc OR ; un classifier inconnu parmi eux bloque
 * le tout, car un classifier permissif ne doit pas absoudre un classifier non reconnu), puis champ License. Le champ License passe en
 * dernier : il contient souvent un texte de copyright. Sans aucune information : chaîne vide (donc inconnue).
 * @param {{ name: string, license_expression?: string, license?: string, classifiers?: string[] }} dist
 * @returns {string}
 */
export function classifyPython(dist) {
  const overridden = effectiveLicense(dist.name, "");
  if (overridden) return overridden;
  if (dist.license_expression?.trim()) return dist.license_expression.trim();
  const classifiers = dist.classifiers ?? [];
  if (classifiers.length > 0) {
    const mapped = classifiers.map((c) => PYTHON_CLASSIFIERS.get(c.trim()) ?? "Unknown");
    const known = [...new Set(mapped.filter((license) => license !== "Unknown"))];
    if (known.length === mapped.length) return known.join(" OR ");
    return known.length === 0 ? "Unknown" : `(${known.join(" OR ")}) AND Unknown`;
  }
  return dist.license?.trim() ?? "";
}

// --- Plancher d'inventaire -------------------------------------------------------------------------------------------
/**
 * Refuse un inventaire anormalement petit : un `pnpm licenses list` qui sort 0 avec `{}` (installation cassée ou
 * partielle) ferait sinon passer l'audit au vert sans avoir évalué un seul paquet.
 * @param {unknown[]} packages
 * @param {number} minimum
 * @param {string} label
 * @returns {unknown[]} l'inventaire, inchangé
 */
export function assertInventoryFloor(packages, minimum, label) {
  if (packages.length < minimum) {
    throw new Error(`inventaire ${label} anormalement petit : ${packages.length} paquets, au moins ${minimum} attendus`);
  }
  return packages;
}

// --- Binaires de plateforme ------------------------------------------------------------------------------------------
// Ces paquets n'existent que pour un système et une architecture : les garder dans les mentions ferait différer le texte
// généré entre Windows, Linux et macOS. Un jeton de plateforme doit être suivi d'une architecture, pour ne pas écarter
// un paquet ordinaire dont le nom contient « linux » (is-linux).
const PLATFORM_BINARY =
  /(?:^|[-/])(?:win32|darwin|linux|freebsd|android|openbsd|sunos|aix|netbsd|openharmony)-(?:x64|x86|ia32|arm64|arm|ppc64|s390x|riscv64|loong64|mips64el|universal)(?:-|$)/;

/**
 * @param {string} name
 * @returns {boolean}
 */
export function isPlatformBinary(name) {
  return name === "fsevents" || PLATFORM_BINARY.test(name);
}

// --- Processus qui charge ee (EE-05) ---------------------------------------------------------------------------------
// Le processus de l'API charge dist/ee.js : toute dépendance de production de l'API partage donc son espace avec du code
// propriétaire. Un GPL ou un AGPL n'y a pas sa place ; un copyleft faible reste permis, en fichiers séparés et non
// modifiés (le build d'ee.js refuse d'inliner du code tiers, plan 02.3-04).
const WEAK_COPYLEFT_TOKEN = /\b(?:LGPL|MPL|EPL|CDDL)\b/i;
const COPYLEFT_TOKEN = /\b(?:GPL|AGPL|LGPL|MPL|EPL|CDDL)\b/i;
const OR_TOKEN = /\bOR\b/;

const byName = (a, b) => compareText(a.name, b.name);

/**
 * Range les paquets de la fermeture de production de l'API : bloqués (aucune branche hors GPL, AGPL ou inconnue),
 * copylefts faibles chargés, et expressions OR utilisées sous leur branche permissive. Fonction pure : l'entrée n'est
 * pas modifiée, chaque liste est triée par nom.
 * @param {{ name: string, versions?: string[], license?: string }[]} packages
 * @param {Record<string, { license: string }>} [overrides]
 * @returns {{
 *   blocked: { name: string, versions?: string[], license: string, reason: string }[],
 *   weakCopyleft: { name: string, license: string }[],
 *   choices: { name: string, license: string }[],
 * }}
 */
export function classifyEeProcess(packages, overrides = OVERRIDES) {
  const blocked = [];
  const weakCopyleft = [];
  const choices = [];
  for (const pkg of packages) {
    const license = effectiveLicense(pkg.name, pkg.license, overrides);
    const verdict = evaluateExpression(license);
    if (!verdict.allowed) {
      blocked.push({ name: pkg.name, versions: pkg.versions, license, reason: verdict.reason });
    } else if (OR_TOKEN.test(license) && COPYLEFT_TOKEN.test(license)) {
      choices.push({ name: pkg.name, license });
    } else if (WEAK_COPYLEFT_TOKEN.test(license) && !isPlatformBinary(pkg.name)) {
      weakCopyleft.push({ name: pkg.name, license });
    }
  }
  return { blocked: blocked.sort(byName), weakCopyleft: weakCopyleft.sort(byName), choices: choices.sort(byName) };
}

// Paquets du workspace importés par apps/api/src sans figurer dans apps/api/package.json : ils résolvent par les chemins
// de tsconfig.base.json, donc leurs dépendances sortent de « pnpm --filter api ». Épinglé par la garde de dérive de
// tests/licenses.spec.ts, qui compare cette liste aux imports réels.
export const EE_PROCESS_UNDECLARED_PACKAGES = Object.freeze(["@nolvi/invoicing"]);

/**
 * Arguments pnpm (à placer avant « licenses ») qui couvrent toute la fermeture du processus api.
 * @returns {string[]}
 */
export function eeProcessFilters() {
  return ["--filter", "api", ...EE_PROCESS_UNDECLARED_PACKAGES.flatMap((name) => ["--filter", name])];
}

// --- Rendu des mentions ----------------------------------------------------------------------------------------------
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Une ligne par paquet « nom | licence | url », triée sans casse, sans version ni binaire de plateforme.
 * Le tri compare des points de code (pas de localeCompare : l'ICU varie selon l'OS).
 * @param {{ name: string, license: string, homepage?: string }[]} packages
 * @returns {string}
 */
export function renderNoticesSection(packages) {
  const lines = new Set();
  for (const pkg of packages) {
    if (isPlatformBinary(pkg.name)) continue;
    lines.add(`${pkg.name} | ${pkg.license} | ${pkg.homepage || "-"}`);
  }
  return [...lines]
    .sort((a, b) => compareText(a.toLowerCase(), b.toLowerCase()) || compareText(a, b))
    .join("\n");
}

// --- Fichier THIRD_PARTY_NOTICES -------------------------------------------------------------------------------------
// Les blocs générés sont encadrés par des marqueurs ; tout ce qui est hors marqueurs (en-tête, section « System
// components in the images ») est écrit à la main et reste intact à la régénération.
export const NOTICE_SECTIONS = Object.freeze({
  npm: { begin: "=== BEGIN GENERATED: npm (production dependencies) ===", end: "=== END GENERATED: npm ===" },
  python: { begin: "=== BEGIN GENERATED: python (Factur-X service image) ===", end: "=== END GENERATED: python ===" },
});

const toLf = (text) => text.replace(/\r\n/g, "\n");

/**
 * Corps d'un bloc généré, ou null si les marqueurs sont absents.
 * @param {string} text
 * @param {keyof typeof NOTICE_SECTIONS} key
 * @returns {string | null}
 */
export function extractSection(text, key) {
  const { begin, end } = NOTICE_SECTIONS[key];
  const source = toLf(text);
  const start = source.indexOf(begin);
  const stop = source.indexOf(end);
  if (start === -1 || stop === -1 || stop < start) return null;
  return source.slice(start + begin.length, stop).replace(/^\n/, "").replace(/\n$/, "");
}

/**
 * Remplace le corps des blocs fournis, ajoute à la fin un bloc dont les marqueurs manquent, ne touche à rien d'autre.
 * @param {string} text
 * @param {Partial<Record<keyof typeof NOTICE_SECTIONS, string>>} sections
 * @returns {string}
 */
export function mergeNotices(text, sections) {
  let result = toLf(text);
  for (const [key, body] of Object.entries(sections)) {
    const { begin, end } = NOTICE_SECTIONS[key];
    const block = `${begin}\n${body}\n${end}`;
    const start = result.indexOf(begin);
    const stop = result.indexOf(end);
    if (start !== -1 && stop > start) {
      result = result.slice(0, start) + block + result.slice(stop + end.length);
    } else {
      result = `${result.replace(/\n*$/, "\n")}\n${block}\n`;
    }
  }
  return result;
}

export const NOTICES_HEADER = `Nolvi third-party notices
==========================

Nolvi is distributed under the GNU Affero General Public License v3.0 (see LICENSE). It builds on the open-source
packages and system components listed below, each under its own licence. Nothing here changes those licences.

The npm and Python sections are generated: run \`node scripts/licenses-audit.mjs write\` (add
\`--python-json <file>\` to refresh the Python section, see scripts/python-licenses.py). Versions are left out on
purpose so that routine dependency bumps do not change this file, and platform-specific binaries are left out so that
Windows, Linux and macOS produce the same text. Lines read "package | licence | home page". Everything outside the
generated blocks is maintained by hand and survives regeneration.
`;
