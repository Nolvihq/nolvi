import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertExternalsResolvable } from "../apps/api/check-bundle-externals.mjs";

// Garde du build de l'API (G-07-1) : tout import externe d'un bundle doit se résoudre depuis le dossier du bundle,
// sinon l'image Docker démarre puis boucle sur migrate.js. Le test travaille sur un faux node_modules temporaire et
// une métafile écrite à la main, au format d'esbuild : aucune base, aucun réseau, aucun vrai build.

type MetafileImport = { path: string; kind: string; external?: boolean };

let root: string;
let outfile: string;

function writePackage(name: string, manifest: Record<string, unknown>, files: Record<string, string>): void {
  const dir = join(root, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", ...manifest }));
  for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, file), content);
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

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "kessel-bundle-externals-"));
  outfile = join(root, "dist", "main.js");
  mkdirSync(join(root, "dist"), { recursive: true });
  writePackage("kessel-fixture-cjs", { main: "index.js" }, { "index.js": "module.exports = {};" });
  // Paquet ESM seul : ses exports n'ont aucune condition require ni default (ERR_PACKAGE_PATH_NOT_EXPORTED côté require).
  writePackage(
    "kessel-fixture-esm",
    { type: "module", exports: { ".": { import: "./index.js" } } },
    { "index.js": "export default {};" },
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
});
