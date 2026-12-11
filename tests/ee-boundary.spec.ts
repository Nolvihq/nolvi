import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import { assertEditionTree, editionMode } from "./support/edition-mode";
import { listFiles, readText, ROOT } from "./support/i18n-scan";
import { moduleSpecifiers } from "./support/module-specifiers";

// Garde de la frontière entre l'édition libre (AGPL) et ee/ (licence propriétaire), EE-02, D4 et D5.
// C'est la vraie garde : la règle @nx/enforce-module-boundaries est coupée pour apps/api (eslint.config.mjs), donc le lint
// seul ne bloque pas un import d'ee depuis l'API. Deux sens :
//  - libre -> ee : aucun import, alias ni chemin ne mène à ee/ (le bundle d'ee est chargé à l'exécution seulement) ;
//  - ee -> libre : ee/ n'importe les packages @nolvi/* qu'en types (sauf @nolvi/shared), ni aucun fichier du libre par un
//    chemin relatif qui sort d'ee/ (sauf en type), sinon ee.js dupliquerait un singleton du libre.
// Lecture du système de fichiers seulement : aucune base, aucun réseau.
// Les spécificateurs fautifs des cas synthétiques sont passés en arguments (chaînes) : un import écrit en clair dans ce
// fichier serait lu par le scan du libre, qui couvre tests/.

const SOURCE_EXTENSION = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const FREE_DIRS = ["apps", "packages", "tests", "scripts", "e2e"];
const MIN_FREE_FILES = 500;
const MIN_ALIAS_FILES = 8;

// --- Helpers ------------------------------------------------------------------------------------------------------

// Vrai si `specifier`, écrit dans `fromFile` (chemin relatif au dépôt, posix), mène sous ee/ : paquet @nolvi/ee*,
// chemin nu « ee/... » (baseUrl « . » de tsconfig.base.json) ou chemin relatif qui se résout sous <dépôt>/ee.
export function eeViolation(fromFile: string, specifier: string): boolean {
  if (specifier.startsWith("@nolvi/ee")) return true;
  if (specifier.startsWith(".")) {
    const resolved = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
    return resolved === "ee" || resolved.startsWith("ee/");
  }
  return specifier === "ee" || specifier.startsWith("ee/");
}

// Retire les commentaires comme moduleSpecifiers, pour qu'une mention en prose ne compte pas.
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/.*$/gm, "$1");
}

// Spécificateurs importés autrement que par « import type » ou « export type » :
// import/export ... from, import "..." (effet de bord), import("...") et require("...").
function valueImports(source: string): string[] {
  const code = stripComments(source);
  const found = new Set<string>();
  for (const match of code.matchAll(/\b(?:import|export)(\s+type\b)?([^'";]*?)\bfrom\s*["']([^"']+)["']/g)) {
    if (!match[1]) found.add(match[3]);
  }
  for (const pattern of [
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ]) {
    for (const match of code.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

// Spécificateurs @nolvi/* (hors @nolvi/shared) importés autrement que par « import type » ou « export type ».
export function valueImportsOfNolvi(source: string): string[] {
  return valueImports(source)
    .filter((specifier) => specifier.startsWith("@nolvi/") && specifier.split("/").slice(0, 2).join("/") !== "@nolvi/shared")
    .sort();
}

// Imports de valeur d'un fichier d'ee/ (`fromFile`, chemin relatif au dépôt, posix) qui mènent hors d'ee/ : un chemin relatif
// qui se résout hors de <dépôt>/ee, ou un chemin nu depuis la racine (baseUrl « . ») qui commence par un dossier du libre.
// esbuild les inclurait dans ee.js, qui dupliquerait alors un singleton du libre. Un import de type est effacé : permis.
export function freeCodeEscapes(fromFile: string, source: string): string[] {
  return valueImports(source)
    .filter((specifier) => {
      if (specifier.startsWith(".")) {
        const resolved = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
        return resolved !== "ee" && !resolved.startsWith("ee/");
      }
      return FREE_DIRS.includes(specifier.split("/")[0]);
    })
    .sort();
}

// Fichiers sources du libre : apps, packages, tests, scripts, e2e, et les fichiers de config à la racine.
function freeSourceFiles(): string[] {
  const rootFiles = readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_EXTENSION.test(entry.name))
    .map((entry) => entry.name);
  return [...FREE_DIRS.flatMap((dir) => listFiles(dir, (path) => SOURCE_EXTENSION.test(path))), ...rootFiles].sort();
}

// Tables d'alias et de chemins : aucune ne doit nommer un chemin dans ee/ (D5). Seul apps/api/build-ee.mjs nomme l'entrée.
const BUILD_EE = "apps/api/build-ee.mjs";
function aliasTableFiles(): string[] {
  const vitestConfigs = ["apps", "packages"].flatMap((dir) => listFiles(dir, (path) => path.endsWith("/vitest.config.ts")));
  return [
    "tsconfig.base.json",
    ...vitestConfigs,
    "apps/api/esbuild-options.mjs",
    "apps/api/esbuild.mjs",
    "apps/api/esbuild.dev.mjs",
    "e2e/build-harness.mjs",
  ];
}

// Littéral de chaîne qui commence par « ee/ », « ./ee/ » ou « ../ee/ » (n'importe quelle profondeur), ou « @nolvi/ee ».
const EE_PATH_LITERAL = /["'`](?:\.{1,2}\/)*ee\/|@nolvi\/ee/;

// --- Cas synthétiques de la garde ---------------------------------------------------------------------------------

describe("garde ee-boundary : helpers", () => {
  it("signale les spécificateurs qui mènent à ee/", () => {
    expect(eeViolation("apps/api/src/x.ts", "@nolvi/ee")).toBe(true);
    expect(eeViolation("apps/api/src/x.ts", "@nolvi/ee/api")).toBe(true);
    expect(eeViolation("apps/api/src/x.ts", "ee/api/src/index")).toBe(true);
    expect(eeViolation("apps/api/src/x.ts", "../../../ee/api/src")).toBe(true);
    expect(eeViolation("apps/api/x.ts", "../../ee")).toBe(true);
  });

  it("ne signale pas les spécificateurs voisins d'ee", () => {
    expect(eeViolation("apps/api/src/x.ts", "../edition/x")).toBe(false);
    expect(eeViolation("apps/api/src/x.ts", "@nolvi/edition")).toBe(false);
    expect(eeViolation("apps/api/src/x.ts", "./build-ee.mjs")).toBe(false);
    expect(eeViolation("apps/api/src/x.ts", "@nestjs/common")).toBe(false);
    expect(eeViolation("apps/api/src/x.ts", "../../ee-notes/x")).toBe(false);
  });

  it("repère un import de valeur de @nolvi/* hors @nolvi/shared, pas un import de type", () => {
    const source = [
      'import type { EeEntry } from "@nolvi/edition";',
      'import { Module } from "@nestjs/common";',
      'import { money } from "@nolvi/shared";',
      'export type { X } from "@nolvi/crm";',
    ].join("\n");
    expect(valueImportsOfNolvi(source)).toEqual([]);
  });

  it("signale les formes de valeur : import nommé, export from, effet de bord, import() et require()", () => {
    const source = [
      'import { EDITION_TOKEN } from "@nolvi/edition";',
      'export * from "@nolvi/crm";',
      'import "@nolvi/db";',
      'const a = await import("@nolvi/auth");',
      'const b = require("@nolvi/payments");',
      'import { type Y } from "@nolvi/ai";',
    ].join("\n");
    expect(valueImportsOfNolvi(source)).toEqual(
      ["@nolvi/ai", "@nolvi/auth", "@nolvi/crm", "@nolvi/db", "@nolvi/edition", "@nolvi/payments"].sort(),
    );
  });

  it("ignore un import qui n'apparaît que dans un commentaire", () => {
    expect(valueImportsOfNolvi('// import { a } from "@nolvi/db";\n/* import "@nolvi/crm"; */')).toEqual([]);
  });

  it("repère un import de valeur qui sort d'ee/ vers le libre (chemin relatif ou chemin nu depuis la racine)", () => {
    const from = "ee/api/src/index.ts";
    const source = [
      'import { x } from "../../../apps/api/src/x";',
      'export * from "../../../packages/crm/src/index";',
      'import "../../../scripts/lib.mjs";',
      'const a = await import("../../../apps/api/src/y");',
      'const b = require("../../../packages/db/src/z");',
      'import { c } from "packages/crm/src/index";',
      'import { d } from "../../../outside";',
    ].join("\n");
    expect(freeCodeEscapes(from, source)).toEqual(
      [
        "../../../apps/api/src/x",
        "../../../apps/api/src/y",
        "../../../packages/crm/src/index",
        "../../../packages/db/src/z",
        "../../../scripts/lib.mjs",
        "../../../outside",
        "packages/crm/src/index",
      ].sort(),
    );
  });

  it("ne repère pas un import relatif qui reste dans ee/, un import de type, ni un paquet npm", () => {
    const from = "ee/api/src/index.ts";
    const source = [
      'import { a } from "./local";',
      'import { b } from "../shared/b";',
      'import { c } from "../../../ee/api/src/c";',
      'import type { D } from "../../../apps/api/src/d";',
      'export type { E } from "../../../packages/crm/src/e";',
      'import { Module } from "@nestjs/common";',
      'import { m } from "@nolvi/shared";',
    ].join("\n");
    expect(freeCodeEscapes(from, source)).toEqual([]);
  });

  it("ignore un import qui sort d'ee/ mais n'apparaît que dans un commentaire", () => {
    expect(freeCodeEscapes("ee/api/src/i.ts", '// import { a } from "../../../apps/api/src/a";')).toEqual([]);
  });

  it("repère un littéral de chemin vers ee/ dans une table d'alias", () => {
    expect(EE_PATH_LITERAL.test('"@nolvi/ee": ["ee/api/src/index.ts"]')).toBe(true);
    expect(EE_PATH_LITERAL.test('alias: { x: "../../ee/api/src" }')).toBe(true);
    expect(EE_PATH_LITERAL.test('alias: { x: "./packages/edition/src" }')).toBe(false);
    expect(EE_PATH_LITERAL.test('const dir = "dist/ee.js"')).toBe(false);
  });
});

// --- Libre -> ee --------------------------------------------------------------------------------------------------

describe("garde ee-boundary : l'édition libre n'atteint jamais ee/", () => {
  it("l'arbre correspond au mode d'édition annoncé (ee/ présent, ou absent avec NOLVI_FREE_EDITION=1)", () => {
    assertEditionTree(editionMode());
  });

  it("aucun fichier du libre n'importe, ne ré-exporte, ne requiert ni ne charge ee par un spécificateur statique", () => {
    const files = freeSourceFiles();
    expect(files.length).toBeGreaterThan(MIN_FREE_FILES);
    const violations = files.flatMap((file) =>
      moduleSpecifiers(readText(file))
        .filter((specifier) => eeViolation(file, specifier))
        .map((specifier) => `${file} -> ${specifier}`),
    );
    expect(violations).toEqual([]);
  });

  it("aucune table d'alias ni de chemins ne nomme un chemin dans ee/", () => {
    const files = aliasTableFiles();
    expect(files.length).toBeGreaterThan(MIN_ALIAS_FILES);
    const offenders = files.filter((file) => EE_PATH_LITERAL.test(stripComments(readText(file))));
    expect(offenders).toEqual([]);
  });

  it("seul apps/api/build-ee.mjs nomme l'entrée ee/api/src dans un fichier de build ou de configuration", () => {
    const configFiles = [...aliasTableFiles(), BUILD_EE, "apps/api/check-bundle-externals.mjs"];
    const naming = configFiles.filter((file) => stripComments(readText(file)).includes("ee/api/src"));
    expect(naming).toEqual([BUILD_EE]);
  });
});

// --- ee -> libre --------------------------------------------------------------------------------------------------

describe("garde ee-boundary : ee/ ne duplique aucun singleton du libre", () => {
  if (editionMode() === "free") {
    it("en édition libre, ee/ est absent et les contrôles côté ee sont remplacés par cette assertion", () => {
      assertEditionTree("free");
    });
    return;
  }

  it("ee/ n'importe les packages @nolvi/* qu'en types, sauf @nolvi/shared", () => {
    const files = listFiles("ee", (path) => SOURCE_EXTENSION.test(path));
    expect(files.length).toBeGreaterThanOrEqual(1);
    const violations = files.flatMap((file) => valueImportsOfNolvi(readText(file)).map((specifier) => `${file} -> ${specifier}`));
    expect(violations).toEqual([]);
  });

  it("ee/ n'importe pas de valeur du libre par un chemin relatif ou un chemin nu qui sort d'ee/", () => {
    const files = listFiles("ee", (path) => SOURCE_EXTENSION.test(path));
    expect(files.length).toBeGreaterThanOrEqual(1);
    const violations = files.flatMap((file) => freeCodeEscapes(file, readText(file)).map((specifier) => `${file} -> ${specifier}`));
    expect(violations).toEqual([]);
  });
});

// --- En-têtes et étiquettes d'ee/ ---------------------------------------------------------------------------------

const EE_SPDX = "SPDX-License-Identifier: LicenseRef-Nolvi-EE";
// Fichiers d'ee/ sans en-tête : le texte de la licence et deux fichiers de configuration JSON (pas de commentaire possible).
const EE_WITHOUT_HEADER = new Set(["ee/LICENSE", "ee/api/project.json", "ee/api/tsconfig.json"]);

describe("garde ee-boundary : en-têtes et étiquettes d'ee/", () => {
  if (editionMode() === "free") {
    it("en édition libre, ee/ est absent et les contrôles d'en-têtes et d'étiquettes sont remplacés par cette assertion", () => {
      assertEditionTree("free");
      expect(existsSync(`${ROOT}/ee`)).toBe(false);
    });
    return;
  }

  const eeFiles = listFiles("ee", () => true);

  it("chaque fichier d'ee/ porte l'identifiant SPDX LicenseRef-Nolvi-EE dans ses trois premières lignes", () => {
    const withHeader = eeFiles.filter((file) => !EE_WITHOUT_HEADER.has(file));
    expect(withHeader.length).toBeGreaterThanOrEqual(1);
    const firstThreeLines = (file: string): string => readText(file).split(/\r?\n/).slice(0, 3).join("\n");
    const missing = withHeader.filter((file) => !firstThreeLines(file).includes(EE_SPDX));
    expect(missing).toEqual([]);
  });

  it("le nom du titulaire n'apparaît que dans ee/LICENSE (D2)", () => {
    const holders = eeFiles.filter((file) => file !== "ee/LICENSE" && readText(file).includes("Copyright"));
    expect(holders).toEqual([]);
  });

  it("ee/api est étiqueté scope:ee et type:ee, jamais type:domain, et sans package.json", () => {
    const project = JSON.parse(readText("ee/api/project.json")) as { tags?: string[] };
    expect(project.tags).toEqual(expect.arrayContaining(["scope:ee", "type:ee"]));
    expect(project.tags).not.toContain("type:domain");
    expect(eeFiles.filter((file) => file.endsWith("/package.json") || file === "ee/package.json")).toEqual([]);
  });
});

// --- Contrainte de dépendance ESLint -------------------------------------------------------------------------------

interface DepConstraint {
  sourceTag: string;
  onlyDependOnLibsWithTags: string[];
}

// Les depConstraints de la règle @nx/enforce-module-boundaries, sur l'entrée de configuration qui couvre tous les fichiers.
async function depConstraints(): Promise<DepConstraint[]> {
  const { default: config } = (await import("../eslint.config.mjs")) as unknown as {
    default: { files?: string[]; rules?: Record<string, unknown> }[];
  };
  const entry = config.find((item) => item.files?.includes("**/*.tsx") && item.rules?.["@nx/enforce-module-boundaries"]);
  const rule = entry?.rules?.["@nx/enforce-module-boundaries"] as [string, { depConstraints: DepConstraint[] }] | undefined;
  if (!rule) throw new Error("depConstraints introuvables dans eslint.config.mjs");
  return rule[1].depConstraints;
}

describe("garde ee-boundary : contrainte scope:ee et contrat documenté", () => {
  it("une seule contrainte scope:ee, qui n'autorise que ee et le libre", async () => {
    const constraints = await depConstraints();
    const eeConstraints = constraints.filter((constraint) => constraint.sourceTag === "scope:ee");
    expect(eeConstraints).toHaveLength(1);
    expect(eeConstraints[0].onlyDependOnLibsWithTags).toEqual(["scope:ee", "type:shared", "type:domain", "type:domain-api", "type:db"]);
  });

  it("aucune autre contrainte n'autorise scope:ee ni type:ee : le libre ne dépend jamais d'ee", async () => {
    const constraints = await depConstraints();
    const allowingEe = constraints
      .filter((constraint) => constraint.sourceTag !== "scope:ee")
      .filter((constraint) => constraint.onlyDependOnLibsWithTags.some((tag) => tag === "scope:ee" || tag === "type:ee"));
    expect(allowingEe).toEqual([]);
  });

  it("MODULES.md documente @nolvi/edition, le dossier ee/, ses étiquettes et la règle à sens unique", () => {
    const modules = readText("MODULES.md");
    for (const text of ["@nolvi/edition", "scope:ee", "type:ee", "ee/"]) expect(modules).toContain(text);
  });
});

// --- Documents : licence racine et README (EE-01, D3) ---------------------------------------------------------------
// Aucun cas de cette section ni des suivantes ne lit ee/ sur le disque : ils tournent dans les deux éditions.

// Empreinte du texte AGPL-3.0, du titre à la fin du fichier, fins de ligne normalisées en LF (valeur du commit 5b53314f).
const AGPL_TEXT_SHA256 = "8d56b405468aad11f87ab5763f901e276e08d9646ff5c8481b1762b6b789e9ed";
const AGPL_TITLE_LINE = `${" ".repeat(20)}GNU AFFERO GENERAL PUBLIC LICENSE`;
const MAX_PREFACE_LINES = 15;
const MIN_MARKDOWN_FILES = 10;

const lf = (text: string): string => text.replace(/\r\n/g, "\n");

// Section de niveau 2 d'un document Markdown dont le titre vaut `title`, jusqu'au titre de niveau 2 suivant (hors blocs de code).
function markdownSection(markdown: string, title: string): string {
  const lines = lf(markdown).split("\n");
  let inFence = false;
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence || !/^## /.test(line)) continue;
    if (start >= 0) return lines.slice(start, index).join("\n");
    if (line.slice(3).trim() === title) start = index;
  }
  return start >= 0 ? lines.slice(start).join("\n") : "";
}

// Cibles des liens Markdown en ligne, des définitions de liens et des attributs HTML, hors blocs et code en ligne.
function linkTargets(markdown: string): string[] {
  const text = lf(markdown)
    .replace(/^(\s*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[^\n]*$/gm, "")
    .replace(/`[^`\n]*`/g, "");
  return [
    ...[...text.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)].map((match) => match[1]),
    ...[...text.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+.*)?$/gm)].map((match) => match[1]),
    ...[...text.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)].map((match) => match[1]),
  ];
}

// Documents Markdown suivis hors ee/, .planning/ et private/ : la CI libre supprime ee/, un lien vers lui casserait.
function publicMarkdownFiles(): string[] {
  return execFileSync("git", ["ls-files", "--cached"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .map((path) => path.trim())
    .filter((path) => path.endsWith(".md") && !/^(ee|\.planning|private)\//.test(path) && existsSync(`${ROOT}/${path}`));
}

describe("documents : licence racine et README (EE-01, D3)", () => {
  const license = lf(readText("LICENSE"));
  const titleIndex = license.indexOf(AGPL_TITLE_LINE);

  it("la licence racine contient une seule fois le titre AGPL, après une préface non vide d'au plus 15 lignes", () => {
    expect(titleIndex).toBeGreaterThanOrEqual(0);
    expect(license.indexOf(AGPL_TITLE_LINE, titleIndex + 1)).toBe(-1);
    const preface = license.slice(0, titleIndex);
    expect(preface.trim()).not.toBe("");
    expect(preface.split("\n").length - 1).toBeLessThanOrEqual(MAX_PREFACE_LINES);
  });

  it("la préface annonce l'exception ee/ : AGPL-3.0, ee/, ee/LICENSE et Nolvi Enterprise License", () => {
    const preface = license.slice(0, Math.max(titleIndex, 0));
    for (const text of ["AGPL-3.0", "ee/", "ee/LICENSE", "Nolvi Enterprise License"]) expect(preface).toContain(text);
  });

  it("le texte AGPL-3.0 est inchangé : l'empreinte du titre à la fin du fichier est celle du commit 5b53314f", () => {
    expect(titleIndex).toBeGreaterThanOrEqual(0);
    const digest = createHash("sha256").update(license.slice(titleIndex)).digest("hex");
    expect(digest).toBe(AGPL_TEXT_SHA256);
  });

  it("la section License du README dit AGPL-3.0 sauf ee/ et renvoie à ee/LICENSE", () => {
    const readme = readText("README.md");
    const licenseSection = markdownSection(readme, "License");
    expect(licenseSection).toContain("AGPL-3.0");
    expect(licenseSection).toContain("`ee/`");
    expect(licenseSection).toContain("`ee/LICENSE`");
    expect(readme).not.toContain("it does not exist yet");
  });

  it("aucun document Markdown public ne contient un lien Markdown vers ee/", () => {
    const files = publicMarkdownFiles();
    expect(files.length).toBeGreaterThanOrEqual(MIN_MARKDOWN_FILES);
    const violations = files.flatMap((file) =>
      linkTargets(readText(file))
        .filter((target) => /^(?:\.{1,2}\/)*ee(?:\/|$|#)/.test(target))
        .map((target) => `${file} -> ${target}`),
    );
    expect(violations).toEqual([]);
  });
});

// --- Documents : FAQ AGPL du README (EE-07) -------------------------------------------------------------------------

const MIN_FAQ_QUESTIONS = 8;

describe("documents : FAQ AGPL (EE-07)", () => {
  const readme = lf(readText("README.md"));
  const faq = markdownSection(readme, "AGPL FAQ");

  it("le README a une section « AGPL FAQ » entre Community et License", () => {
    const titles = readme.split("\n").filter((line) => /^## /.test(line)).map((line) => line.slice(3).trim());
    expect(faq).not.toBe("");
    expect(titles.indexOf("AGPL FAQ")).toBe(titles.indexOf("Community") + 1);
    expect(titles.indexOf("License")).toBe(titles.indexOf("AGPL FAQ") + 1);
  });

  it("la FAQ pose au moins huit questions, chacune en titre de niveau 3 qui finit par un point d'interrogation", () => {
    const questions = faq.split("\n").filter((line) => /^### .*\?$/.test(line));
    expect(questions.length).toBeGreaterThanOrEqual(MIN_FAQ_QUESTIONS);
  });

  it("la FAQ couvre la section 13, l'usage sans modification, ee/LICENSE, le CLA et l'absence d'avis juridique", () => {
    for (const text of ["section 13", "unmodified", "`ee/LICENSE`", "CLA", "not legal advice"]) expect(faq).toContain(text);
  });

  it("la FAQ s'appuie sur le LICENSE du dépôt : aucun renvoi vers la FAQ du site GNU", () => {
    expect(faq).toContain("](LICENSE)");
    expect(readme).not.toMatch(/gnu\.org/i);
  });
});

// --- Documents : règles ee pour agents et contributeurs (EE-06) ------------------------------------------------------

// Texte d'un titre de niveau `level` jusqu'au titre suivant de niveau inférieur ou égal (hors blocs de code).
function headingBlock(markdown: string, heading: string, level: number): string {
  const lines = lf(markdown).split("\n");
  const marker = `${"#".repeat(level)} `;
  let inFence = false;
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const match = /^(#+) /.exec(line);
    if (start >= 0 && match && match[1].length <= level) return lines.slice(start, index).join("\n");
    if (start < 0 && line === `${marker}${heading}`) start = index;
  }
  return start >= 0 ? lines.slice(start).join("\n") : "";
}

describe("documents : règles ee pour agents et contributeurs (EE-06)", () => {
  it("AGENTS.md interdit de toucher ee/ sans demande explicite et nomme la garde et ee/LICENSE", () => {
    const rules = headingBlock(readText("AGENTS.md"), "Rules that are enforced", 2);
    for (const text of ["ee/", "`ee/LICENSE`", "explicitly", "tests/ee-boundary.spec.ts"]) expect(rules).toContain(text);
  });

  it("CONTRIBUTING.md a « The ee/ directory » entre « Pull request » et « CLA »", () => {
    const contributing = lf(readText("CONTRIBUTING.md"));
    const headings = contributing.split("\n").filter((line) => /^### /.test(line));
    const eeIndex = headings.indexOf("### The `ee/` directory");
    expect(eeIndex).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf("### Pull request")).toBe(eeIndex - 1);
    expect(headings.indexOf("### CLA")).toBe(eeIndex + 1);
  });

  it("la section ee/ de CONTRIBUTING.md exige un accord préalable et dit que le libre ne dépend jamais d'ee/", () => {
    const block = headingBlock(readText("CONTRIBUTING.md"), "The `ee/` directory", 3);
    expect(block).toContain("Nolvi Enterprise License");
    expect(block).toMatch(/not touch `ee\/` unless the maintainer/);
    expect(block).toContain("is closed");
    expect(block).toContain("never depends on `ee/`");
  });

  // ee/ est sorti en 1.5.0 : l'annonce vit dans la section de cette release, plus dans [Unreleased].
  it("le CHANGELOG [1.5.0] annonce ee/, l'édition libre inchangée et NOLVI_LICENSE_KEY, avec un lien vers UPGRADE.md", () => {
    const unreleased = headingBlock(readText("CHANGELOG.md"), "[1.5.0] - 2026-12-11", 2);
    for (const text of ["`ee/`", "NOLVI_LICENSE_KEY", "AGPL FAQ"]) expect(unreleased).toContain(text);
    const anchor = "UPGRADE.md#enterprise-edition-directory-ee";
    expect(unreleased).toContain(anchor);
    expect(lf(readText("UPGRADE.md"))).toContain("## Enterprise edition directory (ee/)");
  });
});
