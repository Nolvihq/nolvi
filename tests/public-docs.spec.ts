import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./support/i18n-scan";

// Garde des documents publics (OSS-04, D-07, T-01-29, T-01-30) : aucun chemin privé dans les documents Markdown
// publics, et le guide d'auto-hébergement contient les étapes et les commandes attendues.
// Lecture du système de fichiers et de git seulement : aucune base, aucun réseau, aucun Docker.

// Mêmes motifs que findPrivateReferences de tests/agent-ready.spec.ts. Ils sont recopiés plutôt qu'importés :
// importer un fichier de spec enregistrerait aussi ses suites ici. Le test « motifs alignés » vérifie la copie.
const LEAK_PATTERNS: readonly RegExp[] = [
  /(?<![\w.@-])\/private(?![\w-])/g,
  /(?<![\w.@/-])private\//g,
  /(?<![\w-])\.planning(?![\w-])/g,
];

// Plancher : le balayage ne passe pas à vide si la liste des documents se vide.
const PUBLIC_DOCS_FLOOR = 8;

const ROOT_DOCS = /^(README|CONTRIBUTING|SECURITY|UPGRADE|CODE_OF_CONDUCT|CHANGELOG|RELEASING)\.md$/;

const GUIDE = "docs/self-hosting.md";

// Tirets cadratin et demi-cadratin, interdits dans les documents rédigés par ce plan.
const EM_DASH = String.fromCharCode(0x2014);
const LONG_DASH = new RegExp(`[${EM_DASH}${String.fromCharCode(0x2013)}]`);

export function findPrivateReferences(text: string): string[] {
  const found: string[] = [];
  for (const pattern of LEAK_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const start = Math.max(0, (match.index ?? 0) - 20);
      found.push(text.slice(start, (match.index ?? 0) + match[0].length + 20).replace(/\s+/g, " "));
    }
  }
  return found;
}

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
}

// Documents Markdown publics, suivis ou pas encore ajoutés, hors fichiers ignorés par git.
export function publicMarkdown(): string[] {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.md"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return listed
    .split("\n")
    .map((path) => path.trim())
    .filter((path) => ROOT_DOCS.test(path) || path.startsWith("docs/") || path.startsWith(".github/"))
    .filter((path) => existsSync(join(ROOT, path)));
}

// Titres de niveau 2 et 3 d'un document Markdown, hors blocs de code.
export function headings(markdown: string): string[] {
  const found: string[] = [];
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const match = !inFence && /^#{2,3}\s+(.+?)\s*$/.exec(line);
    if (match) found.push(match[1]);
  }
  return found;
}

// Lignes qui portent un tiret long (numéros base 1).
export function longDashLines(markdown: string): number[] {
  return markdown
    .split("\n")
    .flatMap((line, index) => (LONG_DASH.test(line) ? [index + 1] : []));
}

// Lignes qui lancent `docker compose ` sans `-f ` : elles chargeraient l'override de dev, absent d'une installation
// depuis les assets de release. `docker compose version` ne lit aucun fichier compose : seule exception.
export function composeLinesWithoutFile(markdown: string): string[] {
  return markdown
    .split("\n")
    .filter((line) => line.includes("docker compose ") && !line.includes("-f "))
    .filter((line) => line.trim() !== "docker compose version");
}

describe("règles des documents publics", () => {
  it("signale un chemin privé, y compris .planning/STATE.md", () => {
    expect(findPrivateReferences("see .planning/STATE.md for details")).toHaveLength(1);
    expect(findPrivateReferences("open private/notes.md")).toHaveLength(1);
    expect(findPrivateReferences("see /private/docs")).toHaveLength(1);
    expect(findPrivateReferences("a privately held key, the private network")).toEqual([]);
  });

  it("garde les mêmes motifs que tests/agent-ready.spec.ts", () => {
    const source = read("tests/agent-ready.spec.ts");
    for (const pattern of LEAK_PATTERNS) expect(source, pattern.source).toContain(`/${pattern.source}/g`);
  });

  it("repère une commande compose sans -f et un tiret long", () => {
    const markdown = ["docker compose up -d", "docker compose -f docker-compose.yml up -d", `a ${EM_DASH} b`].join("\n");
    expect(composeLinesWithoutFile(markdown)).toEqual(["docker compose up -d"]);
    expect(longDashLines(markdown)).toEqual([3]);
  });
});

describe("aucun chemin privé dans les documents publics (T-01-29)", () => {
  const files = publicMarkdown();

  it(`balaie au moins ${PUBLIC_DOCS_FLOOR} documents, dont le guide d'auto-hébergement`, () => {
    expect(files.length).toBeGreaterThanOrEqual(PUBLIC_DOCS_FLOOR);
    for (const path of ["README.md", "CONTRIBUTING.md", "SECURITY.md", "UPGRADE.md", GUIDE]) {
      expect(files, path).toContain(path);
    }
  });

  it("ne trouve aucun chemin .planning, private/ ou /private", () => {
    const leaks = files.flatMap((path) => findPrivateReferences(read(path)).map((excerpt) => `${path} : ${excerpt}`));
    expect(leaks).toEqual([]);
  });
});

describe("guide d'auto-hébergement : du poste vierge au premier compte (OSS-04, D-07)", () => {
  const guide = existsSync(join(ROOT, GUIDE)) ? read(GUIDE) : "";

  it("existe et a les sections du parcours rapide", () => {
    expect(guide, `${GUIDE} manque`).not.toBe("");
    const found = headings(guide);
    for (const heading of ["Prerequisites", "Get the files", "Configure", "Start", "First account"]) {
      expect(found, heading).toContain(heading);
    }
  });

  it("donne une commande à chaque étape", () => {
    for (const command of [
      "node scripts/init-env.mjs",
      "openssl rand",
      "docker compose -f docker-compose.release.yml",
      "docker compose -f docker-compose.yml",
      "logs api",
    ]) {
      expect(guide, command).toContain(command);
    }
  });

  it("passe toujours -f à docker compose (l'override de dev n'est jamais chargé, T-01-30)", () => {
    expect(composeLinesWithoutFile(guide)).toEqual([]);
  });

  it("n'a aucun tiret long", () => {
    expect(longDashLines(guide)).toEqual([]);
  });
});
