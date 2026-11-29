import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./support/i18n-scan";

// Garde de RELEASING.md, du README et des notes non publiées (OSS-05, OSS-03, OSS-06, D-02, D-08, D-12) :
// la liste du propriétaire est complète et ordonnée (bascule de visibilité en dernier, scans juste avant).
// Lecture du système de fichiers et de git seulement : aucune base, aucun réseau, aucun Docker.

// Tirets cadratin et demi-cadratin, construits par code : un échappement écrit à la main ne survit pas aux outils.
const LONG_DASH = new RegExp(`[${String.fromCharCode(0x2014)}${String.fromCharCode(0x2013)}]`);

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
}

// Section de niveau 2 dont le titre vaut `title`, jusqu'au titre de niveau 2 suivant (hors blocs de code).
export function section(markdown: string, title: string): string {
  const lines = markdown.split("\n");
  let inFence = false;
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence || !/^## /.test(line)) continue;
    if (start >= 0) return lines.slice(start, index).join("\n");
    if (line.slice(3).trim() === title) start = index;
  }
  return start >= 0 ? lines.slice(start).join("\n") : "";
}

describe("RELEASING.md : liste du propriétaire (D-02, D-12)", () => {
  const releasing = read("RELEASING.md");

  it("a les sections attendues et dit que rien n'est publié", () => {
    for (const title of [
      "Local dry run",
      "Owner checklist",
      "Before going public",
      "First public release",
      "Switch the repository to public",
      "Follow-ups",
    ]) {
      expect(section(releasing, title), title).not.toBe("");
    }
    const intro = releasing.split("\n## ")[0];
    expect(intro).toMatch(/nothing has been published/i);
    expect(intro).toMatch(/run by the owner/i);
  });

  it("contient les commandes et les noms du pipeline", () => {
    for (const needle of [
      "bash scripts/release-dry-run.sh",
      "KESSEL_RELEASE_PUBLISH",
      "gh variable set",
      "gh variable delete",
      "v1.3.1",
      "packages/shared/src/version.ts",
      "cla-signatures",
      "backup/pre-coauthor-rewrite",
      "--mirror",
      "gitleaks git",
      "scripts/check-private-history.sh",
      "--visibility public",
      "release-push.sh",
    ]) {
      expect(releasing, needle).toContain(needle);
    }
    for (const prose of [/legal review/i, /discussions/i, /required status checks/i]) {
      expect(releasing).toMatch(prose);
    }
  });

  it("a au moins douze cases et la bascule de visibilité est la dernière", () => {
    const boxes = releasing.split("\n").filter((line) => /^- \[ \]/.test(line));
    expect(boxes.length).toBeGreaterThanOrEqual(12);
    expect(boxes[boxes.length - 1]).toMatch(/public/i);
    expect(releasing.split("\n").filter((line) => line.includes("--visibility public"))).toHaveLength(1);
    // La bascule appartient à la dernière case : aucune case après la commande.
    const afterSwitch = releasing.slice(releasing.indexOf("--visibility public"));
    expect(afterSwitch.split("\n").filter((line) => /^\s*- \[ \]/.test(line))).toHaveLength(0);
  });

  it("lance gitleaks et la preuve d'historique privé avant la bascule, dans la section de bascule", () => {
    const flip = section(releasing, "Switch the repository to public");
    const switchAt = flip.indexOf("--visibility public");
    expect(switchAt).toBeGreaterThan(0);
    for (const scan of ["gitleaks git", "scripts/check-private-history.sh"]) {
      const at = flip.indexOf(scan);
      expect(at, scan).toBeGreaterThanOrEqual(0);
      expect(at, scan).toBeLessThan(switchAt);
    }
  });

  it("dit le nombre de trailers mesuré et interdit les push globaux", () => {
    expect(releasing).toMatch(/\b30\b[^\n]*Co-Authored-By|Co-Authored-By[^\n]*\b30\b/);
    expect(releasing).toMatch(/\b146\b/);
    expect(releasing).toContain("git push --all");
    expect(releasing).toMatch(/never (be )?push/i);
  });

  it("ne contient aucun tiret long", () => {
    expect(releasing.split("\n").filter((line) => LONG_DASH.test(line))).toEqual([]);
  });
});
