import { cp, mkdir, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Les catalogues i18n de l'API (apps/api/src/i18n/<lang>/*.json) ne sont pas des modules : esbuild ne les inline pas.
// nestjs-i18n les lit au runtime depuis le dossier du bundle (`join(__dirname, "/")`), un dossier par langue. Sans
// cette copie, un bundle lancé hors de `src/` répond avec les clés brutes au lieu du texte.
// Partagé par esbuild.mjs, esbuild.dev.mjs et le harnais UAT (e2e/build-harness.mjs).

const defaultSourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "src/i18n");

/** Copie `<sourceRoot>/<lang>/*.json` vers `<outDir>/<lang>/` pour chaque langue ; ne copie que les .json. */
export async function copyI18nCatalogues(outDir, sourceRoot = defaultSourceRoot) {
  const languages = (await readdir(sourceRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  for (const { name: lang } of languages) {
    const target = resolve(outDir, lang);
    await mkdir(target, { recursive: true });
    const files = (await readdir(resolve(sourceRoot, lang))).filter((file) => file.endsWith(".json"));
    for (const file of files) {
      await cp(resolve(sourceRoot, lang, file), resolve(target, file), { force: true });
    }
  }
}
