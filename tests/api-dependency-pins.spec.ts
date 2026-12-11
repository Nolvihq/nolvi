import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Barrière de dérive des versions (G-07-18, WR-02). apps/api déclare les dépendances d'exécution des paquets qu'il
// inline (règle de .npmrc, cf. apps/api/check-bundle-externals.mjs). Si apps/api et un paquet du monorepo déclarent le
// même nom à deux spécificateurs différents, pnpm installe deux copies : deux instances de plugin better-auth, par
// exemple, qui ne se reconnaissent pas. Lecture du système de fichiers seulement : aucune base, aucun réseau.

type Dependencies = Record<string, string>;

type Drift = { name: string; apiSpecifier: string; packagePath: string; packageSpecifier: string };

type PackageManifest = { path: string; dependencies: Dependencies };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_DIR = join(ROOT, "packages");
const API_MANIFEST = join(ROOT, "apps", "api", "package.json");
const MAX_PACKAGE_DEPTH = 2;

/**
 * Compare les dépendances d'apps/api à celles de chaque paquet : une entrée par nom déclaré des deux côtés avec des
 * spécificateurs différents. Un nom déclaré d'un seul côté n'est pas une dérive.
 */
function findDrift(apiDependencies: Dependencies, packages: PackageManifest[]): Drift[] {
  const drifts: Drift[] = [];
  for (const pkg of packages) {
    for (const [name, packageSpecifier] of Object.entries(pkg.dependencies)) {
      const apiSpecifier = apiDependencies[name];
      if (apiSpecifier !== undefined && apiSpecifier !== packageSpecifier) {
        drifts.push({ name, apiSpecifier, packagePath: pkg.path, packageSpecifier });
      }
    }
  }
  return drifts;
}

/** Chemins des package.json sous packages/, sur `MAX_PACKAGE_DEPTH` niveaux, node_modules exclus. */
function listPackageManifests(dir: string, depth = 1): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const child = join(dir, entry.name);
    const manifest = join(child, "package.json");
    if (existsSync(manifest)) found.push(manifest);
    if (depth < MAX_PACKAGE_DEPTH) found.push(...listPackageManifests(child, depth + 1));
  }
  return found;
}

function readDependencies(manifestPath: string): Dependencies {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { dependencies?: Dependencies };
  return manifest.dependencies ?? {};
}

describe("dérive des versions entre apps/api et les paquets du monorepo", () => {
  it("signale un nom déclaré des deux côtés à deux versions différentes", () => {
    // Arrange
    const api = { x: "1.0.0" };
    const packages = [{ path: "packages/auth/package.json", dependencies: { x: "1.0.1" } }];

    // Act
    const drifts = findDrift(api, packages);

    // Assert
    expect(drifts).toEqual([
      { name: "x", apiSpecifier: "1.0.0", packagePath: "packages/auth/package.json", packageSpecifier: "1.0.1" },
    ]);
  });

  it("ne signale rien pour des versions égales ou des noms déclarés d'un seul côté", () => {
    // Arrange
    const api = { x: "1.0.0", onlyApi: "2.0.0" };
    const packages = [{ path: "packages/auth/package.json", dependencies: { x: "1.0.0", onlyPackage: "3.0.0" } }];

    // Act
    const drifts = findDrift(api, packages);

    // Assert
    expect(drifts).toEqual([]);
  });

  it("ne trouve aucune dérive sur le dépôt", () => {
    // Arrange
    const manifests = listPackageManifests(PACKAGES_DIR).map((path) => ({
      path: relative(ROOT, path).replaceAll("\\", "/"),
      dependencies: readDependencies(path),
    }));

    // Act
    const drifts = findDrift(readDependencies(API_MANIFEST), manifests);

    // Assert
    const report = drifts
      .map((d) => `${d.name} : apps/api ${d.apiSpecifier}, ${d.packagePath} ${d.packageSpecifier}`)
      .join("\n");
    expect(
      drifts,
      `Dérive de version entre apps/api et un paquet du monorepo : pnpm installerait deux copies (deux instances de plugin pour better-auth).\n${report}\nAligner les deux spécificateurs.`,
    ).toEqual([]);
    expect(manifests.length, "aucun package.json trouvé sous packages/ : la lecture du disque est cassée").toBeGreaterThan(0);
  });
});

// @prisma/client a typescript en peer. Si apps/api et packages/shared/db le résolvent avec deux typescript différents,
// pnpm crée deux copies du client : `prisma generate` n'en remplit qu'une et l'API démarre sur l'autre
// (« Named export 'PrismaClient' not found », harness UAT de #162 et #163).
describe("une seule instance de @prisma/client dans pnpm-lock.yaml", () => {
  type Importer = { dependencies?: Record<string, { version: string }> };

  it("apps/api et packages/shared/db résolvent la même copie", async () => {
    // Arrange
    const { parse } = await import("yaml");
    const lock = parse(readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8")) as { importers: Record<string, Importer> };
    const resolved = (importer: string): string | undefined =>
      lock.importers[importer]?.dependencies?.["@prisma/client"]?.version;

    // Act
    const api = resolved("apps/api");
    const db = resolved("packages/shared/db");

    // Assert
    expect(db, "@prisma/client absent de packages/shared/db dans le lockfile").toBeDefined();
    expect(api, "deux copies de @prisma/client : aligner le typescript résolu (override dans pnpm-workspace.yaml)").toBe(db);
  });
});
