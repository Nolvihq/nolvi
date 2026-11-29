import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Garde des liens relatifs des documents publics : chaque lien relatif doit viser un fichier ou un dossier du dépôt,
// avec la casse exacte (GitHub et les runners Linux distinguent la casse, pas un checkout Windows).
// Les URL absolues ne sont pas téléchargées : aucune requête réseau, aucun Docker.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ROOT_DOCS = /^(README|CONTRIBUTING|SECURITY|UPGRADE|RELEASING|CODE_OF_CONDUCT|CHANGELOG)\.md$/;

// Plancher : le balayage ne passe pas à vide si la liste des documents se vide.
const PUBLIC_DOCS_FLOOR = 8;

// Liens Markdown en ligne, définitions de liens de référence, attributs HTML src et href.
const INLINE_LINK = /!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
const REFERENCE_DEFINITION = /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+["'(].*)?$/gm;
const HTML_ATTRIBUTE = /\b(?:src|href)\s*=\s*["']([^"']+)["']/g;

// Schéma d'URL (https:, mailto:...) ou URL sans schéma (//hôte) : pas un chemin du dépôt.
const ABSOLUTE_URL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

function repoFiles(): string[] {
  // Fichiers suivis seulement : un lien vers un fichier jamais ajouté passerait ici et casserait sur GitHub et en CI.
  return execFileSync("git", ["ls-files", "--cached"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .map((path) => path.trim())
    .filter((path) => path !== "" && existsSync(resolve(ROOT, path)));
}

const FILES = repoFiles();
const FILE_SET = new Set(FILES);
const DIR_SET = new Set(
  FILES.flatMap((file) => {
    const parts = file.split("/");
    return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
  }),
);

const PUBLIC_DOCS = FILES.filter(
  (path) => path.endsWith(".md") && (ROOT_DOCS.test(path) || path.startsWith("docs/") || path.startsWith(".github/")),
);

// Retire les blocs de code clôturés et le code en ligne : un exemple de commande n'est pas un lien.
export function stripCode(markdown: string): string {
  return markdown
    .replace(/^(\s*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[^\n]*$/gm, "")
    .replace(/`[^`\n]*`/g, "");
}

export function extractLinks(markdown: string): string[] {
  const text = stripCode(markdown.replace(/\r\n/g, "\n"));
  const links: string[] = [];
  for (const pattern of [INLINE_LINK, REFERENCE_DEFINITION, HTML_ATTRIBUTE]) {
    for (const match of text.matchAll(pattern)) links.push(match[1]);
  }
  return links;
}

// Chemin du dépôt visé par un lien relatif, ou null pour une URL absolue ou une simple ancre.
export function linkTarget(doc: string, link: string): string | null {
  if (ABSOLUTE_URL.test(link)) return null;
  const raw = link.replace(/[#?].*$/, "");
  let path = raw;
  try {
    path = decodeURIComponent(raw);
  } catch {
    // Pourcentage mal formé : on garde le chemin brut, le lien sera signalé cassé au lieu de faire planter le test.
  }
  if (path === "") return null;
  const base = path.startsWith("/") ? ROOT : resolve(ROOT, dirname(doc));
  const absolute = resolve(base, path.replace(/^\/+/, ""));
  return absolute.slice(ROOT.length + 1).split("\\").join("/").replace(/\/$/, "");
}

const resolves = (target: string): boolean => FILE_SET.has(target) || DIR_SET.has(target);

describe("extractLinks et linkTarget", () => {
  it("lit les liens en ligne, de référence et HTML, et ignore le code", () => {
    const markdown = [
      "[guide](docs/self-hosting.md#install) ![logo](./docs/logo.png \"Logo\")",
      "[ref]: CONTRIBUTING.md",
      '<img src="docs/a.png"> <a href="SECURITY.md">x</a>',
      "`[pas un lien](absent.md)`",
      "```",
      "[pas un lien](absent-aussi.md)",
      "```",
    ].join("\n");
    expect(extractLinks(markdown)).toEqual([
      "docs/self-hosting.md#install",
      "./docs/logo.png",
      "CONTRIBUTING.md",
      "docs/a.png",
      "SECURITY.md",
    ]);
  });

  it("ne plante pas sur un pourcentage mal formé et rend le chemin brut, que la spec signalera cassé (LW-06)", () => {
    expect(linkTarget("README.md", "docs/100%.md")).toBe("docs/100%.md");
    expect(linkTarget("README.md", "docs/a%20b.md")).toBe("docs/a b.md");
  });

  it("résout par rapport au document, ignore les URL absolues et les ancres seules", () => {
    expect(linkTarget("docs/self-hosting.md", "../UPGRADE.md#backup")).toBe("UPGRADE.md");
    expect(linkTarget(".github/PULL_REQUEST_TEMPLATE.md", "/CONTRIBUTING.md")).toBe("CONTRIBUTING.md");
    expect(linkTarget("README.md", "https://example.com/a.md")).toBeNull();
    expect(linkTarget("README.md", "mailto:security@example.com")).toBeNull();
    expect(linkTarget("README.md", "#installation")).toBeNull();
  });

  it("distingue la casse d'un chemin", () => {
    expect(resolves("README.md")).toBe(true);
    expect(resolves("readme.md")).toBe(false);
    expect(resolves("docs")).toBe(true);
  });
});

describe("liens relatifs des documents publics", () => {
  it("balaye au moins les documents publics attendus", () => {
    expect(PUBLIC_DOCS.length).toBeGreaterThanOrEqual(PUBLIC_DOCS_FLOOR);
    expect(PUBLIC_DOCS).toEqual(expect.arrayContaining(["README.md", "CONTRIBUTING.md", "SECURITY.md", "UPGRADE.md", "RELEASING.md"]));
  });

  it.each(PUBLIC_DOCS)("%s : chaque lien relatif vise un fichier ou un dossier du dépôt, casse comprise", (doc) => {
    const broken = extractLinks(readFileSync(resolve(ROOT, doc), "utf8"))
      .map((link) => ({ link, target: linkTarget(doc, link) }))
      .filter(({ target }) => target !== null && !resolves(target))
      .map(({ link }) => link);
    expect(broken).toEqual([]);
  });
});
