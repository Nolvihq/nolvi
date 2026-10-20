import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";

// Captures nommées pour le contrôle visuel humain (D-14) : e2e/artifacts/uat/06-<scénario>-<étape>.png (gitignorées).

// Playwright charge ces fichiers en CommonJS : __dirname, pas import.meta.
const here = __dirname;
const SHOT_DIR = resolve(here, "../artifacts/uat");

export async function shot(page: Page, scenario: 1 | 3 | 4, step: string): Promise<void> {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: resolve(SHOT_DIR, `06-${scenario}-${step}.png`), fullPage: true });
}

/** Capture d'un scénario d'un autre fichier UAT v1.2 : e2e/artifacts/uat/<source>-<scénario>-<étape>.png (ex. 07-4-composition). */
export async function shotRef(page: Page, ref: string, step: string): Promise<void> {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: resolve(SHOT_DIR, `${ref}-${step}.png`), fullPage: true });
}
