import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Chargeur de l'entrée ee (D5). Le bundle d'entreprise est un fichier voisin du bundle de l'API : `ee.js` dans le
// dossier de main.js. Le chemin est FIXE et ne dépend jamais de l'environnement (T-02.3-03). L'import passe par une URL
// calculée à l'exécution : un spécificateur littéral serait suivi et inliné par esbuild, ce qui lierait le libre à ee.
// Sous vitest import.meta.url pointe sur src/ : le fichier est absent, donc les specs voient l'édition libre par défaut.

export const EE_BUNDLE_FILE = "ee.js";

export interface LoadEeEntryOptions {
  /** Dossier du bundle ; par défaut celui du fichier courant (dist/ en production). */
  readonly bundleDir?: string;
  /** Substituable dans les specs ; par défaut l'import dynamique natif. */
  readonly importer?: (url: string) => Promise<unknown>;
}

/** Export par défaut d'ee.js, ou null si le fichier n'existe pas. Rejette si l'import échoue. */
export async function loadEeEntry({
  bundleDir = dirname(fileURLToPath(import.meta.url)),
  importer = (url) => import(/* @vite-ignore */ url),
}: LoadEeEntryOptions = {}): Promise<unknown> {
  const file = resolve(bundleDir, EE_BUNDLE_FILE);
  if (!existsSync(file)) return null;
  const loaded = (await importer(pathToFileURL(file).href)) as { default?: unknown } | null;
  return loaded?.default ?? null;
}
