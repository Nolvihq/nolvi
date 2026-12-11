import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Étape de build : les catalogues FR/EN doivent se retrouver à côté de chaque bundle API (sans eux, la traduction
// en production renvoie les clés). Le script est un .mjs partagé par esbuild.mjs, esbuild.dev.mjs et le harnais UAT.

const here = dirname(fileURLToPath(import.meta.url));
const sourceRoot = here;
const scriptUrl = pathToFileURL(resolve(here, "../../copy-i18n.mjs")).href;

type CopyFn = (outDir: string, sourceDir?: string) => Promise<void>;
const loadCopy = async (): Promise<CopyFn> => ((await import(/* @vite-ignore */ scriptUrl)) as { copyI18nCatalogues: CopyFn }).copyI18nCatalogues;

const jsonFiles = async (dir: string): Promise<string[]> => (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();

describe("copyI18nCatalogues", () => {
  let outDir: string;

  beforeEach(async () => {
    outDir = await mkdtemp(join(tmpdir(), "nolvi-i18n-"));
  });

  afterEach(async () => {
    await rm(outDir, { recursive: true, force: true });
  });

  it("copie chaque catalogue JSON de fr et en, octet pour octet", async () => {
    const copy = await loadCopy();

    await copy(outDir);

    for (const lang of ["fr", "en"]) {
      const expected = await jsonFiles(join(sourceRoot, lang));
      expect(expected).toEqual(["ai.json", "api.json", "banking.json", "common.json", "domain.json", "exports.json", "mail.json", "mcp.json", "onboarding.json"]);
      expect(await jsonFiles(join(outDir, lang))).toEqual(expected);
      for (const file of expected) {
        const original = await readFile(join(sourceRoot, lang, file));
        expect((await readFile(join(outDir, lang, file))).equals(original)).toBe(true);
      }
    }
  });

  it("écrase sans erreur lors d'un second appel", async () => {
    const copy = await loadCopy();
    await copy(outDir);
    await writeFile(join(outDir, "fr", "common.json"), "{}");

    await expect(copy(outDir)).resolves.toBeUndefined();

    const original = await readFile(join(sourceRoot, "fr", "common.json"));
    expect((await readFile(join(outDir, "fr", "common.json"))).equals(original)).toBe(true);
  });

  it("ne copie que les fichiers .json", async () => {
    const copy = await loadCopy();
    const fakeSource = await mkdtemp(join(tmpdir(), "nolvi-i18n-src-"));
    try {
      await mkdir(join(fakeSource, "fr"));
      await writeFile(join(fakeSource, "fr", "a.json"), "{}");
      await writeFile(join(fakeSource, "fr", "notes.txt"), "not a catalogue");

      await copy(outDir, fakeSource);

      expect(await readdir(join(outDir, "fr"))).toEqual(["a.json"]);
    } finally {
      await rm(fakeSource, { recursive: true, force: true });
    }
  });

  it("crée le dossier de sortie s'il n'existe pas", async () => {
    const copy = await loadCopy();
    const nested = join(outDir, "deep", "bundle");
    await mkdir(dirname(nested), { recursive: true });

    await copy(nested);

    expect(await jsonFiles(join(nested, "en"))).toContain("onboarding.json");
  });
});
