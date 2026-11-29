import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Vérification CI du contrat de module public décrit dans MODULES.md (AGR-01, D-19).
// Lecture du système de fichiers seulement : aucune base, aucun réseau. Périmètre : packages/* ; les applications
// apps/* restent hors du test dans cette phase (leurs règles sont décrites dans MODULES.md).
//
// Trois règles, toutes tirées de l'existant :
//  1. chaque package porte un CLAUDE.md non vide (la liste vient du disque : un nouveau dossier sans CLAUDE.md échoue) ;
//  2. un package n'importe que les @kessel/* que ses depConstraints d'eslint.config.mjs autorisent ;
//  3. basePrisma (client non scopé) n'apparaît que dans une liste revue, chaque entrée avec sa raison.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_DIR = join(ROOT, "packages");
const NOT_A_PACKAGE_DIRS = new Set(["node_modules", "src", "prisma", "dist", "evals"]);
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"];

// --- Liste des packages -------------------------------------------------------------------------------------

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function childDirectories(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
    .map((entry) => entry.name);
}

// Chemins relatifs à packages/, en séparateur "/" : "ai", "shared", "shared/db". Un enfant direct de packages/ est un
// package ; un sous-dossier d'un package n'en est un que s'il porte son propre package.json ou project.json.
export function listPackages(packagesDir: string = PACKAGES_DIR): string[] {
  const found: string[] = [];
  for (const top of childDirectories(packagesDir)) {
    found.push(top);
    for (const child of childDirectories(join(packagesDir, top))) {
      if (NOT_A_PACKAGE_DIRS.has(child)) continue;
      const dir = join(packagesDir, top, child);
      if (existsSync(join(dir, "package.json")) || existsSync(join(dir, "project.json"))) found.push(`${top}/${child}`);
    }
  }
  return found.sort();
}

// Nom d'import @kessel/* d'un package : le "name" de son package.json, sinon @kessel/<dossier> (portal et shared
// n'ont pas de package.json, leur chemin vient de tsconfig.base.json).
export function packageImportName(pkg: string, packagesDir: string = PACKAGES_DIR): string {
  const manifest = join(packagesDir, pkg, "package.json");
  if (existsSync(manifest)) {
    const name = (JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown }).name;
    if (typeof name === "string" && name.startsWith("@kessel/")) return name;
  }
  return `@kessel/${pkg.split("/").pop()}`;
}

// --- Règle d'import -----------------------------------------------------------------------------------------

const SHARED = "@kessel/shared";
const DB = "@kessel/db";
const PROPOSALS = "@kessel/proposals";

// depConstraints d'eslint.config.mjs : type:shared n'importe rien ; type:db seulement shared ; type:domain
// shared, db et le seul type:domain-api (proposals).
export function isAllowedImport(fromPkg: string, specifier: string, packagesDir: string = PACKAGES_DIR): boolean {
  if (!specifier.startsWith("@kessel/")) return true;
  const target = specifier.split("/").slice(0, 2).join("/");
  if (target === packageImportName(fromPkg, packagesDir)) return true;
  if (fromPkg === "shared") return false;
  if (fromPkg === "shared/db") return target === SHARED;
  return target === SHARED || target === DB || target === PROPOSALS;
}

// Spécificateurs de module d'un source TypeScript : import/export ... from, import("..."), require("..."), import "...".
// Les commentaires sont retirés d'abord pour qu'une mention en prose ne compte pas.
export function moduleSpecifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/.*$/gm, "$1");
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*["']([^"']+)["']/g,
  ];
  const found = new Set<string>();
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

export function importsOf(file: string): string[] {
  return moduleSpecifiers(readFileSync(file, "utf8"));
}

// --- Accès DB : liste revue de basePrisma -------------------------------------------------------------------

// forOrg(orgId) est la règle. basePrisma (client non scopé) n'est admis que pour les fichiers ci-dessous, revus un
// à un. Un nouvel usage fait échouer le test jusqu'à ce qu'il soit ajouté ici après revue, avec sa raison. Une
// entrée qui finit par "/" couvre un dossier. « Mention » : le mot n'apparaît que dans un commentaire.
export const BASE_PRISMA_ALLOWLIST: { path: string; reason: string }[] = [
  {
    path: "packages/crm/src/crm.service.ts",
    reason: "DealActivity n'a pas de colonne orgId (scopé via Deal) ; transactions avec verrou brut, orgId explicite partout",
  },
  {
    path: "packages/invoicing/src/credit-note.service.ts",
    reason: "numéro d'avoir alloué par SQL brut dans une transaction non scopée ; orgId explicite dans chaque where",
  },
  {
    path: "packages/invoicing/src/invoice-issue.service.ts",
    reason: "numéro de facture gapless alloué par SQL brut (FOR UPDATE) dans une transaction non scopée ; orgId explicite",
  },
  {
    path: "packages/invoicing/src/index.ts",
    reason: "mention dans un commentaire seulement (description de l'émission de facture)",
  },
  {
    path: "packages/payments/src/payment.service.ts",
    reason: "écritures de paiement et idempotence des évènements Stripe (table sans org) ; chargement paresseux de @kessel/db",
  },
  {
    path: "packages/payments/src/stripe.tokens.ts",
    reason: "mention dans un commentaire seulement (recherche publique par empreinte du jeton)",
  },
  {
    path: "packages/projects/src/projects.service.ts",
    reason: "Task n'a pas de colonne orgId (scopé via Project) ; écriture faite après vérification d'appartenance",
  },
  {
    path: "packages/proposals/src/delivery.service.ts",
    reason: "accès public par jeton (l'org n'est pas connue avant la lecture) et enregistrement de signature en transaction",
  },
  {
    path: "packages/shared/db/src/",
    reason: "le client brut est instancié ici et enveloppé par forOrg ; il n'en sort pas",
  },
];

export function isBasePrismaAllowed(relativePath: string): boolean {
  return BASE_PRISMA_ALLOWLIST.some((entry) =>
    entry.path.endsWith("/") ? relativePath.startsWith(entry.path) : relativePath === entry.path,
  );
}

// --- Parcours des sources non spec de src/ ------------------------------------------------------------------

function isSpecFile(name: string): boolean {
  return /\.(spec|test)\.[cm]?[jt]sx?$/.test(name);
}

function* walkSources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") yield* walkSources(full);
    } else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext)) && !isSpecFile(entry.name)) {
      yield full;
    }
  }
}

function nonSpecSources(pkg: string): string[] {
  const src = join(PACKAGES_DIR, pkg, "src");
  return isDirectory(src) ? [...walkSources(src)] : [];
}

function relativeToRoot(file: string): string {
  return file.slice(ROOT.length + 1).split("\\").join("/");
}

// --- Tests --------------------------------------------------------------------------------------------------

describe("module contract: packages/*", () => {
  const packages = listPackages();

  it("lists the packages from the file system (guards against a vacuous run)", () => {
    expect(packages.length).toBeGreaterThanOrEqual(11);
    expect(packages).toContain("shared/db");
    expect(packages).toContain("shared");
  });

  it.each(packages)("%s has a non-empty CLAUDE.md", (pkg) => {
    const file = join(PACKAGES_DIR, pkg, "CLAUDE.md");
    expect(existsSync(file), `packages/${pkg}/CLAUDE.md is missing`).toBe(true);
    expect(readFileSync(file, "utf8").trim().length, `packages/${pkg}/CLAUDE.md is empty`).toBeGreaterThan(0);
  });

  it.each(packages)("%s imports only the @kessel/* packages its dependency constraints allow", (pkg) => {
    const violations: string[] = [];
    for (const file of nonSpecSources(pkg)) {
      for (const specifier of importsOf(file)) {
        if (!isAllowedImport(pkg, specifier)) violations.push(`${relativeToRoot(file)} imports ${specifier}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("uses basePrisma only in reviewed files (otherwise: forOrg)", () => {
    const unreviewed: string[] = [];
    for (const pkg of packages) {
      for (const file of nonSpecSources(pkg)) {
        const path = relativeToRoot(file);
        if (readFileSync(file, "utf8").includes("basePrisma") && !isBasePrismaAllowed(path)) unreviewed.push(path);
      }
    }
    expect(unreviewed, "add the file to BASE_PRISMA_ALLOWLIST after review, with its reason").toEqual([]);
  });

  it("keeps every allowlist entry real and justified", () => {
    for (const entry of BASE_PRISMA_ALLOWLIST) {
      expect(entry.reason.trim().length, `${entry.path}: reason is empty`).toBeGreaterThan(0);
      expect(existsSync(join(ROOT, entry.path)), `${entry.path} no longer exists, remove the entry`).toBe(true);
    }
  });
});

describe("module contract: the rules themselves", () => {
  it("refuses a domain package importing another domain package", () => {
    expect(isAllowedImport("invoicing", "@kessel/auth")).toBe(false);
    expect(isAllowedImport("projects", "@kessel/crm")).toBe(false);
  });

  it("allows shared, db and proposals from a domain package, and its own name", () => {
    expect(isAllowedImport("invoicing", "@kessel/shared")).toBe(true);
    expect(isAllowedImport("invoicing", "@kessel/db")).toBe(true);
    expect(isAllowedImport("invoicing", "@kessel/proposals")).toBe(true);
    expect(isAllowedImport("proposals", "@kessel/proposals")).toBe(true);
  });

  it("lets shared import no @kessel/* and db only shared", () => {
    expect(isAllowedImport("shared", "@kessel/db")).toBe(false);
    expect(isAllowedImport("shared/db", "@kessel/shared")).toBe(true);
    expect(isAllowedImport("shared/db", "@kessel/proposals")).toBe(false);
  });

  it("ignores specifiers that are not @kessel/*, and judges deep imports by their package", () => {
    expect(isAllowedImport("shared", "zod")).toBe(true);
    expect(isAllowedImport("ai", "./providers/anthropic")).toBe(true);
    expect(isAllowedImport("ai", "@kessel/auth/src/index")).toBe(false);
  });

  it("reads static, type-only, re-export, dynamic and require specifiers", () => {
    const source = [
      'import { a } from "@kessel/db";',
      'import type { B } from "@kessel/shared";',
      'export * from "@kessel/proposals";',
      'const mod = await import("@kessel/auth");',
      'const x = require("@kessel/crm");',
      'import "@kessel/payments";',
      "import {",
      "  c,",
      '} from "@kessel/invoicing";',
    ].join("\n");
    expect(moduleSpecifiers(source).sort()).toEqual(
      [
        "@kessel/auth",
        "@kessel/crm",
        "@kessel/db",
        "@kessel/invoicing",
        "@kessel/payments",
        "@kessel/proposals",
        "@kessel/shared",
      ].sort(),
    );
  });

  it("does not count a specifier that only appears in a comment", () => {
    const source = ['// import x from "@kessel/auth"', '/* from "@kessel/crm" */', 'import y from "@kessel/db"; // note'].join("\n");
    expect(moduleSpecifiers(source)).toEqual(["@kessel/db"]);
  });

  it("matches allowlist entries by exact path or by directory prefix", () => {
    expect(isBasePrismaAllowed("packages/crm/src/crm.service.ts")).toBe(true);
    expect(isBasePrismaAllowed("packages/shared/db/src/client.ts")).toBe(true);
    expect(isBasePrismaAllowed("packages/crm/src/new-service.ts")).toBe(false);
    expect(isBasePrismaAllowed("packages/shared/dbx/src/client.ts")).toBe(false);
  });
});
