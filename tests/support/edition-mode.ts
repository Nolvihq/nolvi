import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Mode d'édition des specs qui touchent ee/ (plan 02.3-02, D10) : « full » (ee/ présent, cas normal) ou « free »
// (job CI free-edition : ee/ supprimé, NOLVI_FREE_EDITION=1). Un spec ne doit jamais passer à vide : sans ee/ et sans
// le drapeau, la garde échoue au lieu de laisser croire que l'édition libre a été testée.
// Fichier de support, pas un spec : il n'importe aucun spec.

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const EE_DIR = join(ROOT, "ee");

export type EditionMode = "full" | "free";

export function editionMode(env: NodeJS.ProcessEnv = process.env): EditionMode {
  return env.NOLVI_FREE_EDITION === "1" ? "free" : "full";
}

export function assertEditionTree(mode: EditionMode, root: string = ROOT): void {
  const eeDir = join(root, "ee");
  if (mode === "free") {
    if (existsSync(eeDir)) throw new Error("NOLVI_FREE_EDITION=1 but ee/ is present: the free-edition job must delete ee/ first");
    return;
  }
  if (!existsSync(join(eeDir, "LICENSE"))) {
    throw new Error("ee/ is missing: restore it, or set NOLVI_FREE_EDITION=1 as the free-edition CI job does");
  }
}
