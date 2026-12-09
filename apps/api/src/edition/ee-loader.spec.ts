import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EE_BUNDLE_FILE, loadEeEntry } from "./ee-loader";

// Chemins du chargeur d'ee.js (D5) : fichier absent, fichier présent, aucune lecture de l'environnement (T-02.3-03).
// Les dossiers sont temporaires et l'importer est substitué : aucun vrai module n'est évalué ici (voir tests/ee-load.spec.ts).

describe("loadEeEntry", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nolvi-ee-loader-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("fichier absent : rend null sans jamais appeler l'importer", async () => {
    const importer = vi.fn();

    const entry = await loadEeEntry({ bundleDir: dir, importer });

    expect(entry).toBeNull();
    expect(importer).not.toHaveBeenCalled();
  });

  it("fichier présent : l'importer reçoit l'URL de fichier exacte, une seule fois, et le chargeur rend l'export par défaut", async () => {
    writeFileSync(join(dir, EE_BUNDLE_FILE), "");
    const defaultExport = { createModule: () => ({ module: class {} }) };
    const importer = vi.fn(async (_url: string) => ({ default: defaultExport }));

    const entry = await loadEeEntry({ bundleDir: dir, importer });

    expect(entry).toBe(defaultExport);
    expect(importer).toHaveBeenCalledTimes(1);
    expect(importer).toHaveBeenCalledWith(pathToFileURL(join(dir, EE_BUNDLE_FILE)).href);
  });

  it("fichier présent sans export par défaut : rend null", async () => {
    writeFileSync(join(dir, EE_BUNDLE_FILE), "");

    const entry = await loadEeEntry({ bundleDir: dir, importer: async () => ({}) });

    expect(entry).toBeNull();
  });

  it("fichier présent dont l'import échoue : l'erreur remonte au résolveur", async () => {
    writeFileSync(join(dir, EE_BUNDLE_FILE), "");

    await expect(
      loadEeEntry({
        bundleDir: dir,
        importer: async () => {
          throw new SyntaxError("bundle cassé");
        },
      }),
    ).rejects.toThrow(SyntaxError);
  });

  it("le source du chargeur ne lit jamais l'environnement : le chemin est fixe", () => {
    const source = readFileSync(fileURLToPath(new URL("./ee-loader.ts", import.meta.url)), "utf8");

    expect(source).not.toContain("process.env");
  });
});
