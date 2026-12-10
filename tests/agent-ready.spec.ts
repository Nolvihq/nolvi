import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Garde CI « agent-ready » (AGR-02, D-20, D-21) : les skills versionnés existent et sont corrects, AGENTS.md y
// renvoie, rien de privé ne fuit dans les documents publics et la règle d'ignore ne publie que .claude/skills/.
// Lecture du système de fichiers et de git seulement : aucune base, aucun réseau.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS_DIR = join(ROOT, ".claude", "skills");
const AGENTS_FILE = join(ROOT, "AGENTS.md");
const MODULES_FILE = join(ROOT, "MODULES.md");

export const REQUIRED_SKILLS = ["add-module", "add-mcp-tool", "add-v1-endpoint", "add-ai-provider"];

// --- Parcours des fichiers -------------------------------------------------------------------------------------

function listFiles(dir: string, accept: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".git")) return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full, accept);
    return accept(entry.name) ? [full] : [];
  });
}

function skillFiles(): string[] {
  return listFiles(SKILLS_DIR, () => true);
}

function packageClaudeFiles(): string[] {
  return listFiles(join(ROOT, "packages"), (name) => name === "CLAUDE.md");
}

// Documents publics soumis au balayage anti-fuite : skills, AGENTS.md, MODULES.md, CLAUDE.md des packages.
function publicDocuments(): string[] {
  return [...skillFiles(), AGENTS_FILE, MODULES_FILE, ...packageClaudeFiles()].filter((file) => existsSync(file));
}

function readText(file: string): string {
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

const rel = (file: string): string => relative(ROOT, file).split("\\").join("/");

// --- Règle d'ignore (git check-ignore) ----------------------------------------------------------------------

// git check-ignore -q : 0 = ignoré, 1 = non ignoré, autre = erreur (dépôt absent, git absent) qui fait échouer le test.
export function isIgnored(path: string, cwd: string = ROOT): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", path], { cwd, stdio: "ignore" });
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
}

// --- Frontmatter d'un SKILL.md ------------------------------------------------------------------------------

export function parseFrontmatter(text: string): Record<string, string> | null {
  const match = /^---\n([\s\S]*?)\n---(\n|$)/.exec(text.replace(/\r\n/g, "\n"));
  if (!match) return null;
  const fields: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (pair) fields[pair[1]] = pair[2].trim();
  }
  return fields;
}

// --- Fuite de chemins privés ------------------------------------------------------------------------------------

// Un chemin, pas le mot isolé : « /private », « private/… » (début de mot, pas « a/private » ni « deprivate/ ») et
// « .planning ». Les références sont rendues sous forme d'extraits pour que l'échec dise où chercher.
const LEAK_PATTERNS: readonly RegExp[] = [
  /(?<![\w.@-])\/private(?![\w-])/g,
  /(?<![\w.@/-])private\//g,
  /(?<![\w-])\.planning(?![\w-])/g,
];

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

// --- Chemins cités entre accents graves -------------------------------------------------------------------------

const CITED_PATH = /^(?:apps|packages|tests)\/[^\s`*<>{}[\]|]+$/;

// Chemins de fichier cités en ligne (`apps/...`, `packages/...`, `tests/...`). Les blocs de code clôturés sont
// ignorés ; les jokers (*) et les substituts (<nom>, {a,b}) sont exclus : ils ne désignent pas un fichier précis.
export function citedPaths(markdown: string): string[] {
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, "");
  const found = new Set<string>();
  for (const match of withoutFences.matchAll(/`([^`\n]+)`/g)) {
    if (CITED_PATH.test(match[1])) found.add(match[1].replace(/[.,;:]+$/, ""));
  }
  return [...found];
}

// --- Tests -------------------------------------------------------------------------------------------------------

describe("agent-ready: .claude ignore rule (D-21)", () => {
  it("règle d'ignore de .claude : seuls les skills sont publiés", () => {
    expect(isIgnored(".claude/settings.local.json")).toBe(true);
    expect(isIgnored(".claude/worktrees/x")).toBe(true);
    expect(isIgnored(".claude/CLAUDE.md")).toBe(true);
    expect(isIgnored(".claude/settings.json")).toBe(true);
    expect(isIgnored(".claude/skills/add-mcp-tool/SKILL.md")).toBe(false);
  });

  it("ne suit aucun fichier de .claude hors de .claude/skills/", () => {
    const tracked = execFileSync("git", ["ls-files", "--", ".claude"], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const outside = tracked.filter((path) => !path.startsWith(".claude/skills/"));
    expect(outside).toEqual([]);
  });
});

describe("agent-ready: versioned skills (D-20)", () => {
  it.each(REQUIRED_SKILLS)("%s has a SKILL.md with a name equal to its folder and a description", (skill) => {
    const file = join(SKILLS_DIR, skill, "SKILL.md");
    expect(existsSync(file), `${rel(file)} manque`).toBe(true);
    const meta = parseFrontmatter(readText(file));
    expect(meta, `${rel(file)} : frontmatter absent`).not.toBeNull();
    expect(meta?.name).toBe(skill);
    expect(meta?.description?.length ?? 0).toBeGreaterThan(20);
  });

  it("cites only repository paths that exist", () => {
    const missing: string[] = [];
    for (const file of [...skillFiles(), AGENTS_FILE].filter((candidate) => existsSync(candidate))) {
      for (const cited of citedPaths(readText(file))) {
        if (!existsSync(join(ROOT, cited))) missing.push(`${rel(file)} : ${cited}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("writes skills in English with the sections an agent expects", () => {
    for (const skill of REQUIRED_SKILLS) {
      const text = readText(join(SKILLS_DIR, skill, "SKILL.md"));
      for (const heading of ["## When to use", "## Steps", "## Checklist", "## Pitfalls"]) {
        expect(text, `${skill} : ${heading}`).toContain(heading);
      }
    }
  });
});

describe("agent-ready: AGENTS.md (D-21)", () => {
  it("points to the skills, MODULES.md and the package CLAUDE.md files", () => {
    expect(existsSync(AGENTS_FILE)).toBe(true);
    const text = readText(AGENTS_FILE);
    expect(text).toContain(".claude/skills/");
    expect(text).toContain("MODULES.md");
    expect(text).toContain("CLAUDE.md");
    for (const skill of REQUIRED_SKILLS) expect(text, `AGENTS.md ne cite pas ${skill}`).toContain(skill);
  });
});

describe("agent-ready: no private reference in public documents (T-05-63)", () => {
  it("covers the skills, AGENTS.md, MODULES.md and every package CLAUDE.md (guards against a vacuous run)", () => {
    const documents = publicDocuments().map(rel);
    expect(documents).toContain("AGENTS.md");
    expect(documents).toContain("MODULES.md");
    expect(documents.some((path) => path.startsWith(".claude/skills/"))).toBe(true);
    expect(documents.filter((path) => path.endsWith("/CLAUDE.md")).length).toBeGreaterThanOrEqual(11);
  });

  it("finds no /private, private/ or .planning path in any of them", () => {
    const leaks = publicDocuments().flatMap((file) =>
      findPrivateReferences(readText(file)).map((excerpt) => `${rel(file)} : ${excerpt}`),
    );
    expect(leaks).toEqual([]);
  });

  it("reads real files (every scanned document is a non-empty file)", () => {
    for (const file of publicDocuments()) {
      expect(statSync(file).isFile(), rel(file)).toBe(true);
      expect(readText(file).trim().length, rel(file)).toBeGreaterThan(0);
    }
  });
});

// --- Règle des surfaces publiques : une seule formulation ----------------------------------------------------

const PR_TEMPLATE_FILE = join(ROOT, ".github", "PULL_REQUEST_TEMPLATE.md");

// Fragments que les trois documents doivent tous porter : la règle vise les documents métier, et les deux
// exceptions (configuration et données CRM) sont nommées.
export const PUBLIC_SURFACE_RULE_FRAGMENTS = [
  "business documents",
  "DELETE /api/v1/webhooks/{id}",
  "PATCH /api/v1/deals/{id}",
] as const;

export function missingRuleFragments(text: string): string[] {
  return PUBLIC_SURFACE_RULE_FRAGMENTS.filter((fragment) => !text.includes(fragment));
}

describe("agent-ready: one wording for the public-surface rule", () => {
  it("signale un texte sans les documents métier ni les exceptions (le contrôle n'est pas vacant)", () => {
    expect(missingRuleFragments("MCP tools and API endpoints never issue, send, sign, delete or transmit.")).toEqual([
      ...PUBLIC_SURFACE_RULE_FRAGMENTS,
    ]);
    expect(missingRuleFragments("business documents, `DELETE /api/v1/webhooks/{id}`")).toEqual([
      "PATCH /api/v1/deals/{id}",
    ]);
    expect(missingRuleFragments(PUBLIC_SURFACE_RULE_FRAGMENTS.join(" "))).toEqual([]);
  });

  it.each([
    ["AGENTS.md", AGENTS_FILE],
    ["MODULES.md", MODULES_FILE],
    [".github/PULL_REQUEST_TEMPLATE.md", PR_TEMPLATE_FILE],
  ])("%s porte la règle sur les documents métier et les deux exceptions", (_name, file) => {
    expect(existsSync(file), `${rel(file)} manque`).toBe(true);
    expect(missingRuleFragments(readText(file)), rel(file)).toEqual([]);
  });
});

describe("agent-ready: the rules themselves", () => {
  it("flags /private, private/ and .planning paths", () => {
    expect(findPrivateReferences("see /private/docs for details")).toHaveLength(1);
    expect(findPrivateReferences("see `/private`")).toHaveLength(1);
    expect(findPrivateReferences("open private/notes.md")).toHaveLength(1);
    expect(findPrivateReferences("edit .planning/STATE.md")).toHaveLength(1);
    expect(findPrivateReferences("the .planning folder")).toHaveLength(1);
  });

  it("does not flag the isolated word or unrelated paths", () => {
    expect(findPrivateReferences("a private method on a private class")).toEqual([]);
    expect(findPrivateReferences("packages/shared/private-key.ts and apps/api/src/private/x.ts")).toEqual([]);
    expect(findPrivateReferences("the planning phase")).toEqual([]);
  });

  it("extracts inline repository paths and ignores wildcards, placeholders and fenced blocks", () => {
    const markdown = [
      "Edit `apps/api/src/mcp/run-tool.ts` and `tests/module-contract.spec.ts`.",
      "Not a file: `packages/*/CLAUDE.md`, `packages/<name>/src/index.ts`, `pnpm exec vitest run --root apps/api`.",
      "```bash",
      "ls `apps/api/src/never-checked`",
      "```",
    ].join("\n");
    expect(citedPaths(markdown)).toEqual(["apps/api/src/mcp/run-tool.ts", "tests/module-contract.spec.ts"]);
  });

  it("parses a frontmatter and rejects a file without one", () => {
    expect(parseFrontmatter("---\nname: add-x\ndescription: Use when adding x.\n---\n# Body")).toEqual({
      name: "add-x",
      description: "Use when adding x.",
    });
    expect(parseFrontmatter("# No frontmatter")).toBeNull();
    expect(parseFrontmatter("---\r\nname: a\r\n---\r\n")).toEqual({ name: "a" });
  });
});
