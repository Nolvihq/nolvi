import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, parse } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertExternalsResolvable } from "../apps/api/check-bundle-externals.mjs";

// Garde du build de l'API (G-07-1) : tout import externe d'un bundle doit se résoudre depuis le dossier du bundle,
// sinon l'image Docker démarre puis boucle sur migrate.js. Le test travaille sur un faux node_modules temporaire et
// une métafile écrite à la main, au format d'esbuild : aucune base, aucun réseau, aucun vrai build.
//
// Isolation (G-07-18, IN-03) : la fixture vit sous un dossier dédié de os.tmpdir(), jamais dans le dépôt, dont le
// node_modules serait sur le chemin de résolution. beforeAll vérifie aussi que NODE_PATH est vide et qu'aucun dossier
// ancêtre ne porte un paquet de fixture : sinon un « paquet présent » pourrait venir d'ailleurs que de la fixture.

type MetafileImport = { path: string; kind: string; external?: boolean };

const FIXTURES_DIR_NAME = "kessel-guard-fixtures";

let fixturesDir: string;
let root: string;
let outfile: string;

function writePackage(name: string, manifest: Record<string, unknown>, files: Record<string, string>): void {
  const dir = join(root, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", ...manifest }));
  for (const [file, content] of Object.entries(files)) {
    const target = join(dir, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function metafileOf(imports: MetafileImport[]) {
  return { inputs: {}, outputs: { "dist/main.js": { imports } } };
}

function external(path: string, kind = "import-statement"): MetafileImport {
  return { path, kind, external: true };
}

function failureMessage(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("la garde aurait dû échouer");
}

/** Dossiers ancêtres de la fixture (racine du disque incluse) : tous ceux que Node parcourt en cherchant un paquet. */
function ancestorsOf(dir: string): string[] {
  const out: string[] = [];
  let current = dirname(dir);
  while (current !== dirname(current)) {
    out.push(current);
    current = dirname(current);
  }
  out.push(parse(dir).root);
  return out;
}

const FIXTURE_NAMES = ["cjs", "esm", "noroot", "customcond", "requireonly", "dual", "missing"].map((suffix) => `kessel-fixture-${suffix}`);

/** Vrai si le dossier de recherche de paquets `dir` porte l'un des paquets de la fixture. */
function hasFixturePackage(dir: string): boolean {
  return existsSync(join(dir, "@kessel-fixture")) || FIXTURE_NAMES.some((name) => existsSync(join(dir, name)));
}

beforeAll(() => {
  fixturesDir = join(tmpdir(), FIXTURES_DIR_NAME);
  mkdirSync(fixturesDir, { recursive: true });
  root = mkdtempSync(join(fixturesDir, "run-"));
  outfile = join(root, "dist", "main.js");
  mkdirSync(join(root, "dist"), { recursive: true });

  // pnpm exec renseigne NODE_PATH avec ses propres dossiers (.pnpm/node_modules) : on ne peut donc pas exiger une valeur
  // vide, mais aucune entrée ne doit porter un paquet de fixture.
  const lookupDirs = [
    ...(process.env.NODE_PATH ?? "").split(delimiter).filter((entry) => entry !== ""),
    ...ancestorsOf(root).map((ancestor) => join(ancestor, "node_modules")),
  ];
  for (const dir of lookupDirs) {
    expect(
      hasFixturePackage(dir),
      `${dir} contient un paquet de fixture (NODE_PATH ou node_modules d'un ancêtre) : il masquerait un paquet manquant. Le supprimer ou vider NODE_PATH.`,
    ).toBe(false);
  }

  writePackage("kessel-fixture-cjs", { main: "index.js" }, { "index.js": "module.exports = {};" });
  // Paquet ESM seul : ses exports n'ont aucune condition require ni default (ERR_PACKAGE_PATH_NOT_EXPORTED côté require).
  writePackage(
    "kessel-fixture-esm",
    {
      type: "module",
      exports: {
        ".": { import: "./index.js" },
        "./sub": { import: "./sub.js" },
        "./features/*": { import: "./features/*.js" },
      },
    },
    { "index.js": "export default {};", "sub.js": "export default {};", "features/a.js": "export default {};" },
  );
  // Paquet dont la cible d'import de la racine est absente du disque.
  writePackage(
    "kessel-fixture-noroot",
    { type: "module", exports: { ".": { import: "./gone.js" } } },
    { "other.js": "export default {};" },
  );
  // Conditions personnalisées avant import : seules node, import et default sont actives pour le chargeur ESM d'un bundle.
  writePackage(
    "kessel-fixture-customcond",
    {
      type: "module",
      exports: { ".": { "dev-source": "./src/absent.ts", types: "./index.d.ts", import: "./index.js" } },
    },
    { "index.js": "export default {};" },
  );
  // WR-02 : carte exports qui ne porte que require (et types) : require.resolve l'accepte, le chargeur ESM du bundle non.
  writePackage(
    "kessel-fixture-requireonly",
    { exports: { ".": { require: "./index.cjs", types: "./index.d.ts" } } },
    { "index.cjs": "module.exports = {};", "index.d.ts": "export {};" },
  );
  // Paquet double (import et require) : doit passer, la décision par les conditions d'import ne crée pas de faux positif.
  writePackage(
    "kessel-fixture-dual",
    { exports: { ".": { import: "./index.mjs", require: "./index.cjs" } } },
    { "index.mjs": "export default {};", "index.cjs": "module.exports = {};" },
  );
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("assertExternalsResolvable", () => {
  it("échoue quand la métafile est absente", () => {
    // Act + Assert
    expect(() => assertExternalsResolvable(undefined, outfile)).toThrow();
  });

  it("échoue quand la métafile n'a aucune sortie", () => {
    // Act + Assert
    expect(() => assertExternalsResolvable({ inputs: {}, outputs: {} }, outfile)).toThrow();
  });

  it("liste chaque paquet introuvable, dédupliqué et trié, avec le bundle concerné", () => {
    // Arrange
    const metafile = metafileOf([
      external("kessel-fixture-missing", "require-call"),
      external("@kessel-fixture/missing/sub", "dynamic-import"),
      external("kessel-fixture-missing", "import-statement"),
    ]);

    // Act
    const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

    // Assert
    expect(message).toContain(outfile);
    expect(message).toContain("@kessel-fixture/missing/sub");
    expect(message).toContain("kessel-fixture-missing");
    expect(message.indexOf("@kessel-fixture/missing/sub")).toBeLessThan(message.indexOf("kessel-fixture-missing"));
    expect(message.split("kessel-fixture-missing").length - 1).toBe(1);
  });

  it("ne liste ni le paquet CJS présent, ni le paquet ESM seul, ni les modules Node, ni un import relatif", () => {
    // Arrange
    const metafile = metafileOf([
      external("kessel-fixture-cjs"),
      external("kessel-fixture-esm"),
      external("node:fs"),
      external("fs"),
      { path: "src/local.ts", kind: "import-statement", external: false },
      external("kessel-fixture-missing"),
    ]);

    // Act
    const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

    // Assert
    expect(message).toContain("kessel-fixture-missing");
    expect(message).not.toContain("kessel-fixture-cjs");
    expect(message).not.toContain("kessel-fixture-esm");
    expect(message).not.toContain("node:fs");
    expect(message).not.toContain("src/local.ts");
  });

  it("échoue sur un import @kessel/* resté externe, même résoluble", () => {
    // Arrange
    writePackage("@kessel/crm", { main: "index.js" }, { "index.js": "module.exports = {};" });
    const metafile = metafileOf([external("@kessel/crm")]);

    // Act
    const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

    // Assert
    expect(message).toContain("@kessel/crm");
  });

  it("ne lève rien quand tous les imports externes se résolvent", () => {
    // Arrange
    const metafile = metafileOf([
      external("kessel-fixture-cjs", "require-call"),
      external("kessel-fixture-esm", "dynamic-import"),
      external("node:path"),
      external("fs"),
    ]);

    // Act + Assert
    expect(() => assertExternalsResolvable(metafile, outfile)).not.toThrow();
  });

  describe("sous-chemins et cartes exports (WR-01)", () => {
    it("ne liste pas un sous-chemin ESM seul exporté dont le fichier est présent", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-esm/sub")]);

      // Act + Assert
      expect(() => assertExternalsResolvable(metafile, outfile)).not.toThrow();
    });

    it("ne liste pas un sous-chemin couvert par un motif * dont le fichier est présent", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-esm/features/a")]);

      // Act + Assert
      expect(() => assertExternalsResolvable(metafile, outfile)).not.toThrow();
    });

    it("liste un sous-chemin couvert par un motif * dont le fichier manque", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-esm/features/zzz")]);

      // Act
      const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

      // Assert
      expect(message).toContain("kessel-fixture-esm/features/zzz");
    });

    it("liste un sous-chemin que la carte exports ne définit pas", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-esm/missing")]);

      // Act
      const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

      // Assert
      expect(message).toContain("kessel-fixture-esm/missing");
    });

    it("liste une racine exportée dont le fichier cible d'import manque", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-noroot")]);

      // Act
      const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

      // Assert
      expect(message).toContain("kessel-fixture-noroot");
    });

    it("saute les conditions personnalisées placées avant import : la première condition active gagne", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-customcond")]);

      // Act + Assert
      expect(() => assertExternalsResolvable(metafile, outfile)).not.toThrow();
    });
  });

  describe("carte exports décidée par les conditions d'import (WR-02)", () => {
    it("liste un paquet dont la carte exports n'a que require, bien que require.resolve le trouve", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-requireonly")]);

      // Act
      const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

      // Assert
      expect(message).toContain("kessel-fixture-requireonly");
      expect(message).toContain("sous-chemin");
    });

    it("ne liste pas un paquet qui exporte à la fois import et require", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-dual")]);

      // Act + Assert
      expect(() => assertExternalsResolvable(metafile, outfile)).not.toThrow();
    });
  });

  describe("message de remédiation (IN-01)", () => {
    it("sépare les sous-chemins non exportés des paquets manquants", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-esm/missing"), external("kessel-fixture-missing")]);

      // Act
      const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

      // Assert
      expect(message).toContain("sous-chemin");
      expect(message).toContain("kessel-fixture-esm/missing");
      expect(message).toContain("kessel-fixture-missing");
    });

    it("cite .npmrc pour la règle de déclaration et le test de dérive pour la règle de version", () => {
      // Arrange
      const metafile = metafileOf([external("kessel-fixture-missing")]);

      // Act
      const message = failureMessage(() => assertExternalsResolvable(metafile, outfile));

      // Assert
      expect(message).toContain(".npmrc");
      expect(message).toContain("tests/api-dependency-pins.spec.ts");
    });
  });
});
