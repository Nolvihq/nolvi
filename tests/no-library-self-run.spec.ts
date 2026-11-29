import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Barrière contre l'auto-exécution des bibliothèques (G-07-22). esbuild inline les modules de packages/* dans les
// bundles d'apps/api : un bloc `if (process.argv[1].includes("migrate"))` de packages/auth/src/migrate.ts se déclenchait
// donc dans migrate.js, avant main(), lançait une seconde migration Better Auth en parallèle puis `process.exit(0)`
// avant la reprise D-06 des comptes existants. Un point d'entrée CLI vit dans un fichier `*-cli.ts` que rien n'importe.
// Lecture du système de fichiers seulement : aucune base, aucun réseau.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_SUFFIX = "-cli";
const IGNORED_DIRS = new Set(["node_modules", "dist"]);
// Idiomes d'auto-exécution d'un module (IN-05) : lecture de argv sous toutes ses formes, `require.main === module`,
// `import.meta.main`, et `import.meta.url` (ou fileURLToPath(import.meta.url)) comparé à autre chose. L'usage de
// import.meta.url pour calculer un chemin (dirname, new URL) n'est pas une comparaison et reste permis.
// Limite : une lecture de argv via un alias (`const p = process; p.argv`) n'est pas détectée.
const SELF_RUN_IDIOMS = [
  String.raw`process\s*(?:\.\s*argv|\[\s*["']argv["']\s*\])`,
  String.raw`\{[^}]*\bargv\b[^}]*\}\s*=\s*process\b`,
  String.raw`import\s*\{[^}]*\bargv\b[^}]*\}\s*from\s*["'](?:node:)?process["']`,
  String.raw`require\s*\.\s*main\s*[!=]==?\s*module\b`,
  String.raw`\bmodule\s*[!=]==?\s*require\s*\.\s*main\b`,
  String.raw`import\s*\.\s*meta\s*\.\s*main\b`,
  String.raw`import\s*\.\s*meta\s*\.\s*url\s*[!=]==?`,
  String.raw`[!=]==?\s*(?:fileURLToPath\s*\(\s*)?import\s*\.\s*meta\s*\.\s*url\b`,
  String.raw`fileURLToPath\s*\(\s*import\s*\.\s*meta\s*\.\s*url\s*\)\s*[!=]==?`,
];
const ARGV_READER = new RegExp(SELF_RUN_IDIOMS.join("|"));
// Une importation statique, un import dynamique ou un require dont le chemin se termine par `-cli`.
const CLI_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["'][^"']*-cli(?:\.[cm]?[jt]s)?["']/;

function isSpec(file: string): boolean {
  return /\.(spec|test)\.[cm]?[jt]sx?$/.test(file);
}

function isCliFile(file: string): boolean {
  return /-cli\.[cm]?[jt]sx?$/.test(file);
}

/** Fichiers .ts/.tsx sous `dir`, node_modules et dist exclus. */
function listSources(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    const child = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listSources(child));
    else if (/\.tsx?$/.test(entry.name)) found.push(child);
  }
  return found;
}

/** Les dossiers `src` de chaque paquet de packages/, y compris packages/shared/<paquet>/src. */
function listPackageSrcDirs(): string[] {
  const dirs: string[] = [];
  const walk = (dir: string, depth: number): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      const child = join(dir, entry.name);
      if (entry.name === "src") dirs.push(child);
      else if (depth < 3) walk(child, depth + 1);
    }
  };
  walk(join(ROOT, "packages"), 1);
  return dirs;
}

function listApiSrcDirs(): string[] {
  return readdirSync(join(ROOT, "apps"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(ROOT, "apps", entry.name, "src"))
    .filter((dir) => {
      try {
        readdirSync(dir);
        return true;
      } catch {
        return false;
      }
    });
}

/** Fichiers (hors specs et hors `*-cli.ts`) dont le texte contient un idiome d'auto-exécution (ARGV_READER). */
function findArgvReaders(files: string[], readText: (file: string) => string): string[] {
  return files.filter((file) => !isSpec(file) && !isCliFile(file) && ARGV_READER.test(readText(file)));
}

/** Fichiers (specs comprises) qui importent un module `*-cli`. */
function findCliImporters(files: string[], readText: (file: string) => string): string[] {
  return files.filter((file) => CLI_IMPORT.test(readText(file)));
}

function readUtf8(file: string): string {
  return readFileSync(file, "utf8");
}

function rel(file: string): string {
  return relative(ROOT, file).split("\\").join("/");
}

describe("aucune bibliothèque ne s'exécute seule au chargement (G-07-22)", () => {
  it("repère un module qui lit process.argv et ignore les specs et les fichiers *-cli", () => {
    // Arrange
    const texts: Record<string, string> = {
      "lib/a.ts": 'if (process.argv[1].includes("x")) run();',
      "lib/b.ts": "export const b = 1;",
      "lib/run-cli.ts": "const target = process.argv[2];",
      "lib/a.spec.ts": "process.argv.push('x');",
    };

    // Act
    const readers = findArgvReaders(Object.keys(texts), (file) => texts[file] ?? "");

    // Assert
    expect(readers).toEqual(["lib/a.ts"]);
  });

  it("repère les idiomes d'auto-exécution équivalents à process.argv (IN-05)", () => {
    // Arrange
    const texts: Record<string, string> = {
      "argv-crochets.ts": 'const target = process["argv"][1];',
      "argv-destructure.ts": "const { argv } = process;",
      "argv-destructure-multiple.ts": "const { argv, env } = process;",
      "argv-import.ts": 'import { argv } from "node:process";',
      "require-main.ts": "if (require.main === module) run();",
      "require-main-inverse.ts": "if (module === require.main) run();",
      "meta-main.ts": "if (import.meta.main) run();",
      "meta-url-comparee.ts": "if (import.meta.url === entryUrl) run();",
      "meta-url-comparee-apres.ts": "if (entryUrl !== import.meta.url) return;",
      "meta-url-chemin.ts": "if (fileURLToPath(import.meta.url) === entryPath) run();",
      "meta-url-chemin-apres.ts": "if (entryPath == fileURLToPath(import.meta.url)) run();",
      "meta-url-argv.ts": "if (import.meta.url === pathToFileURL(process.argv[1]).href) run();",
      // Usages légitimes : ni argv, ni comparaison.
      "dirname.ts": "const here = dirname(fileURLToPath(import.meta.url));",
      "meta-url-lue.ts": "const base = new URL('./a.json', import.meta.url);",
      "require-simple.ts": "const x = require('node:fs'); const m = module.exports;",
      "env.ts": "const { env } = process;",
    };

    // Act
    const readers = findArgvReaders(Object.keys(texts), (file) => texts[file] ?? "");

    // Assert
    expect(readers).toEqual([
      "argv-crochets.ts",
      "argv-destructure.ts",
      "argv-destructure-multiple.ts",
      "argv-import.ts",
      "require-main.ts",
      "require-main-inverse.ts",
      "meta-main.ts",
      "meta-url-comparee.ts",
      "meta-url-comparee-apres.ts",
      "meta-url-chemin.ts",
      "meta-url-chemin-apres.ts",
      "meta-url-argv.ts",
    ]);
  });

  it("repère un import d'un module *-cli sous toutes ses formes", () => {
    // Arrange
    const texts: Record<string, string> = {
      "a.ts": 'import { run } from "./migrate-cli";',
      "b.ts": 'await import("./migrate-cli.js");',
      "c.ts": 'import "./migrate-cli";',
      "d.ts": 'const x = require("../auth/src/migrate-cli");',
      "e.ts": 'import { run } from "./migrate";',
      "f.ts": 'import { cli } from "./client";',
    };

    // Act
    const importers = findCliImporters(Object.keys(texts), (file) => texts[file] ?? "");

    // Assert
    expect(importers).toEqual(["a.ts", "b.ts", "c.ts", "d.ts"]);
  });

  it("aucun module de packages/*/src ne s'auto-exécute (argv, require.main, import.meta) hors d'un fichier *-cli.ts", () => {
    // Arrange
    const files = listPackageSrcDirs().flatMap(listSources);

    // Act
    const readers = findArgvReaders(files, readUtf8).map(rel);

    // Assert
    expect(
      readers,
      `Ces modules lisent process.argv ou testent s'ils sont le point d'entrée : ${readers.join(", ")}. Un bundle (apps/api/dist/migrate.js, main.js) inline les ` +
        "modules de packages/* : un test d'exécution sur process.argv s'y déclenche au chargement, avant main(), et son " +
        "process.exit() coupe la migration avant la reprise D-06 (G-07-22). Déplacez le code dans un fichier *-cli.ts que " +
        "rien n'importe.",
    ).toEqual([]);
  });

  it("aucun module de packages/ ou d'apps/*/src n'importe un fichier *-cli", () => {
    // Arrange
    const files = [...listPackageSrcDirs(), ...listApiSrcDirs()].flatMap(listSources);

    // Act
    const importers = findCliImporters(files, readUtf8).map(rel);

    // Assert
    expect(
      importers,
      `Ces modules importent un fichier *-cli : ${importers.join(", ")}. Un point d'entrée CLI s'exécute au chargement : ` +
        "l'importer le ferait tourner dans un bundle (G-07-22).",
    ).toEqual([]);
  });
});
