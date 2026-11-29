import { execFileSync } from "node:child_process";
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

// Fichiers suivis ou ajoutables, chemins exacts (casse comprise : la CI Linux y est sensible, pas Windows).
function repositoryFiles(): string[] {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .map((path) => path.trim())
    .filter((path) => path !== "");
}

// Cibles relatives des liens et images Markdown ou HTML, sans ancre ; URL absolues et ancres pures ignorées.
export function relativeTargets(markdown: string): string[] {
  const targets = [
    ...[...markdown.matchAll(/!?\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)].map((match) => match[1]),
    ...[...markdown.matchAll(/<(?:img|a)\s[^>]*(?:src|href)="([^"]+)"/g)].map((match) => match[1]),
  ];
  return targets
    .filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith("#"))
    .map((target) => target.split("#")[0].replace(/^\.\//, "").replace(/\/$/, ""));
}

// Cibles relatives des images seulement (Markdown ou balise img).
export function imageTargets(markdown: string): string[] {
  return relativeTargets(
    [...markdown.matchAll(/!\[[^\]]*\]\([^)]+\)|<img\s[^>]*>/g)].map((match) => match[0]).join("\n"),
  );
}

function exists(files: readonly string[], target: string): boolean {
  return files.includes(target) || files.some((file) => file.startsWith(`${target}/`));
}

describe("README.md : structure, statut honnête et liens (OSS-05, D-08)", () => {
  const readme = read("README.md");
  const files = repositoryFiles();

  it("a les sections de référence et une sous-section par module", () => {
    for (const title of [
      "Why Kessel",
      "Features",
      "Screenshots",
      "Quick start",
      "Self-hosting",
      "Development",
      "Status",
      "Community",
      "License",
    ]) {
      expect(section(readme, title), title).not.toBe("");
    }
    const features = section(readme, "Features");
    for (const module of [
      "CRM",
      "Proposals and AI",
      "Projects",
      "Time tracking",
      "Invoicing and Factur-X",
      "E-invoicing transmission",
      "Client portal",
      "Public API and webhooks",
      "MCP server for AI assistants",
    ]) {
      expect(features, module).toMatch(new RegExp(`^### ${module}\\s*$`, "m"));
    }
  });

  it("ne garde aucune affirmation périmée et dit le statut réel", () => {
    for (const stale of ["v1.2_shipped", "Planned (v2)", "70%", "Not started", "cp .env.example .env"]) {
      expect(readme, stale).not.toContain(stale);
    }
    expect(readme.split("\n").filter((line) => LONG_DASH.test(line))).toEqual([]);
    const status = section(readme, "Status");
    expect(status).toMatch(/v1\.3[^\n]*shipped/i);
    expect(status).toMatch(/v1\.4[^\n]*in progress/i);
  });

  it("renvoie vers le guide, la contribution, la sécurité, les notices, la licence et les Discussions", () => {
    for (const link of [
      "docs/self-hosting.md",
      "CONTRIBUTING.md",
      "SECURITY.md",
      "THIRD_PARTY_NOTICES",
      "LICENSE",
      "https://github.com/assinscreedFC/kessel/discussions",
    ]) {
      expect(readme, link).toContain(link);
    }
  });

  it("chaque lien relatif vise un fichier ou un dossier du dépôt, casse comprise", () => {
    const targets = relativeTargets(readme);
    expect(targets.length).toBeGreaterThan(5);
    expect(targets.filter((target) => !exists(files, target))).toEqual([]);
  });

  it("n'affiche aucune image inventée : marqueur et liste des captures tant qu'aucune n'est validée", () => {
    const images = imageTargets(readme);
    expect(images.filter((target) => !files.includes(target))).toEqual([]);
    if (images.length === 0) {
      const screenshots = section(readme, "Screenshots");
      expect(screenshots).toContain("<!-- README-CAPTURES: pending owner validation -->");
      expect(screenshots).toContain("docs/readme-captures.md");
    }
    expect(readme.split("\n").filter((line) => line.includes("README-CAPTURES")).length).toBeLessThanOrEqual(1);
  });
});

describe("docs/readme-captures.md : captures à produire (D-08)", () => {
  const captures = read("docs/readme-captures.md");

  it("liste au moins six captures avec tous leurs champs", () => {
    const entries = captures.split(/\n(?=### )/).filter((block) => block.startsWith("### "));
    expect(entries.length).toBeGreaterThanOrEqual(6);
    for (const entry of entries) {
      for (const field of ["Id:", "Screen:", "Shows:", "Demo data:", "Size:", "Target:"]) {
        expect(entry, `${entry.split("\n")[0]} ${field}`).toContain(field);
      }
      expect(entry).toMatch(/Target:\s*`docs\/assets\/[^`]+`/);
    }
  });

  it("décrit le circuit motion-lab, le contrôle d'image et la validation du propriétaire", () => {
    expect(captures).toContain("routing-motion-lab");
    expect(captures).toContain("node tools/controle_image.mjs");
    expect(captures).toMatch(/owner/i);
    expect(captures).toContain("README-CAPTURES");
    expect(captures.split("\n").filter((line) => LONG_DASH.test(line))).toEqual([]);
  });
});

// Notes de la préparation open source : la section « ## [Unreleased] » de CHANGELOG.md tant qu'elle a des
// sous-sections, sinon la section de version suivante (la release v1.3.1 renomme Unreleased et en recrée une vide,
// RELEASING.md point 12) : la garde reste verte après la release.
export function unreleased(changelog: string): string {
  const start = changelog.indexOf("## [Unreleased]");
  if (start < 0) return "";
  const next = changelog.indexOf("\n## [", start + 1);
  const notes = changelog.slice(start, next < 0 ? undefined : next);
  if (notes.includes("\n### ") || next < 0) return notes;
  const after = changelog.indexOf("\n## [", next + 1);
  return changelog.slice(next + 1, after < 0 ? undefined : after);
}

describe("CHANGELOG.md, AGENTS.md et gabarit de release (OSS-03, D-07)", () => {
  const changelog = read("CHANGELOG.md");
  const notes = unreleased(changelog);

  it("la section Unreleased a Added, Changed et Security, sans tiret long", () => {
    for (const subsection of ["### Added", "### Changed", "### Security"]) {
      expect(notes, subsection).toContain(subsection);
    }
    expect(notes.split("\n").filter((line) => LONG_DASH.test(line))).toEqual([]);
  });

  it("Security annonce le refus des secrets d'exemple en production avec un renvoi vers UPGRADE.md", () => {
    const security = notes.slice(notes.indexOf("### Security"));
    expect(security).toMatch(/example secrets?/i);
    expect(security).toMatch(/production/i);
    expect(security).toContain("UPGRADE.md");
  });

  it("Added cite le pipeline de release, les images, le guide, l'installation de dev et les fichiers communautaires", () => {
    const added = notes.slice(notes.indexOf("### Added"), notes.indexOf("### Changed"));
    for (const needle of [
      /release workflow/i,
      /four (release )?images/i,
      /portal image/i,
      /docs\/self-hosting\.md/,
      /pnpm dev:setup/,
      /issue forms/i,
      /CODE_OF_CONDUCT\.md/,
      /CLA/,
      /THIRD_PARTY_NOTICES/,
      /secret scan/i,
    ]) {
      expect(added, String(needle)).toMatch(needle);
    }
  });

  it("les notes de la release 1.3 restent celles de la section 1.3.0", () => {
    const printed = execFileSync("node", ["scripts/release.mjs", "notes", "v1.3"], { cwd: ROOT, encoding: "utf8" });
    expect(printed).toContain("Compliance & distribution");
    expect(printed).not.toContain("RELEASING.md");
    expect(printed).not.toContain("pnpm dev:setup");
  });

  it("AGENTS.md renvoie vers RELEASING.md et compte le compose de release parmi les gabarits anglais", () => {
    const agents = read("AGENTS.md");
    const readFirst = agents.slice(agents.indexOf("## Read this first"), agents.indexOf("## Skills"));
    expect(readFirst).toMatch(/^\|[^\n]*\|\s*`RELEASING\.md`\s*\|$/m);
    const language = agents.slice(agents.indexOf("## Language"), agents.indexOf("## Translations"));
    expect(language).toContain("`docker-compose.release.yml`");
    expect(read("tests/i18n-docs.spec.ts")).toMatch(/CONFIG_TEMPLATES[^;]*"docker-compose\.release\.yml"/);
  });
});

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
