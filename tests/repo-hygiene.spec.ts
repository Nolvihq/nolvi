import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Hygiène du dépôt avant ouverture (D-09) : aucun chemin privé n'est suivi par git, tous sont ignorés,
// et l'exception gitleaks ne peut pas masquer une vraie clé. Lecture de git et de fichiers seulement.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PRIVATE_PATHS_FILE = join(ROOT, "scripts", "private-paths.txt");
const GITLEAKS_FILE = join(ROOT, ".gitleaks.toml");
const SCRIPT_FILE = join(ROOT, "scripts", "check-private-history.sh");

const REQUIRED_PATHS = [
  ".planning/",
  "private/",
  "_nlnet-grant/",
  "_funding-ecosystem/",
  "tmp/",
  "graphify-out/",
  ".claude/settings.local.json",
  ".vscode/",
  ".gstack/",
  ".gsd/",
  ".env",
  ".env.local",
  "e2e/.auth/",
  "e2e/artifacts/",
  "packages/ai/evals/out/",
  "2026-06-24_candidature-nlnet-ngi-taler.md",
  "kessel-taler-genai-prompt-log.txt",
  ":(glob)**/.claude/settings.local.json",
  ":(glob)**/.env.[!e]*",
  ":(glob)**/*.p12",
];

// Copie du wrapper de agent-ready.spec.ts : importer ce spec ferait rejouer ses blocs describe dans ce run.
// git check-ignore -q : 0 = ignoré, 1 = non ignoré, autre = erreur qui fait échouer le test.
function isIgnored(path: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", path], { cwd: ROOT, stdio: "ignore" });
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
}

function trackedFiles(path: string): string[] {
  const out = execFileSync("git", ["ls-files", "--", path], { cwd: ROOT, encoding: "utf8" });
  return out.split("\n").filter((line) => line.length > 0);
}

// Lignes brutes du fichier, CR final conservé : le test dédié détecte une liste en CRLF sans normalisation.
function rawEntries(): string[] {
  return readFileSync(PRIVATE_PATHS_FILE, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0 && !line.startsWith("#"));
}

function privatePaths(): string[] {
  return rawEntries().map((line) => line.replace(/\r$/, ""));
}

// Un dossier (entrée finissant par /) est interrogé par un fichier qu'il contiendrait : la réponse de
// git check-ignore ne dépend alors pas de l'existence du dossier sur la machine (absent en CI).
// Un pathspec glob (:(glob)**/motif) est interrogé par un fichier imbriqué qu'il doit couvrir.
const GLOB_PREFIX = ":(glob)**/";

function isGlobEntry(entry: string): boolean {
  return entry.startsWith(GLOB_PREFIX);
}

function ignoreProbe(entry: string): string {
  if (isGlobEntry(entry)) return `nested/dir/${entry.slice(GLOB_PREFIX.length).replace("[!e]*", "production").replace("*", "probe")}`;
  return entry.endsWith("/") ? `${entry}probe` : entry;
}

describe("chemins privés", () => {
  it("la liste existe, sans CR ni espace final, avec tous les chemins attendus", () => {
    expect(existsSync(PRIVATE_PATHS_FILE)).toBe(true);
    for (const line of rawEntries()) {
      expect(line, `entrée avec CR ou espace final : ${JSON.stringify(line)}`).toBe(line.trimEnd());
    }
    expect(privatePaths()).toEqual(expect.arrayContaining(REQUIRED_PATHS));
  });

  it("tout chemin de la liste est ignoré par git", () => {
    for (const entry of privatePaths()) {
      expect(isIgnored(ignoreProbe(entry)), `non ignoré : ${entry}`).toBe(true);
    }
  });

  // LW-07 : une entrée glob doit réellement couvrir un fichier imbriqué (et pas .env.example), sinon la preuve passerait
  // à vide. Dépôt temporaire sans .gitignore : seuls les pathspecs de la liste sont en jeu.
  it("les pathspecs glob de la liste couvrent les fichiers imbriqués, jamais .env.example", () => {
    const globEntries = privatePaths().filter(isGlobEntry);
    const dir = mkdtempSync(join(tmpdir(), "nolvi-pathspec-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      const probes = globEntries.map(ignoreProbe);
      for (const file of [...probes, "apps/api/.env.example", ".env.example", "apps/x/keep.txt"]) {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), "x");
      }
      const matched = (entry: string): string[] =>
        execFileSync("git", ["ls-files", "--others", "--", entry], { cwd: dir, encoding: "utf8" })
          .split("\n")
          .filter((line) => line.length > 0);

      expect(globEntries.length).toBeGreaterThanOrEqual(3);
      for (const entry of globEntries) {
        expect(matched(entry), entry).toEqual([ignoreProbe(entry)]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aucun chemin de la liste n'est suivi par git", () => {
    for (const entry of privatePaths()) {
      expect(trackedFiles(entry), `suivi par git : ${entry}`).toEqual([]);
    }
  });
});

// Blocs [[allowlists]] du .gitleaks.toml, lus ligne à ligne (pas de dépendance TOML).
function allowlistBlocks(): string[] {
  const content = readFileSync(GITLEAKS_FILE, "utf8").replace(/\r/g, "");
  return content
    .split(/^\[\[allowlists\]\]\s*$/m)
    .slice(1)
    .map((block) => block.split(/^\[/m)[0] ?? "");
}

describe(".gitleaks.toml", () => {
  it("garde les règles par défaut", () => {
    expect(readFileSync(GITLEAKS_FILE, "utf8")).toMatch(/^useDefault\s*=\s*true\s*$/m);
  });

  it("n'a aucune exception globale : chaque bloc cible une règle, des chemins et des valeurs", () => {
    const blocks = allowlistBlocks();
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block).toMatch(/^targetRules\s*=/m);
      expect(block).toMatch(/^paths\s*=/m);
      expect(block).toMatch(/^regexes\s*=/m);
      expect(block).toMatch(/^condition\s*=\s*"AND"\s*$/m);
    }
  });

  it("ne réduit au silence que generic-api-key dans les fichiers .spec.ts et .spec.tsx", () => {
    for (const block of allowlistBlocks()) {
      expect(block).toMatch(/^targetRules\s*=\s*\["generic-api-key"\]\s*$/m);
      expect(block).toMatch(/^paths\s*=\s*\['''\\\.spec\\\.tsx\?\$'''\]\s*$/m);
    }
  });
});

describe("scripts/check-private-history.sh", () => {
  const script = existsSync(SCRIPT_FILE) ? readFileSync(SCRIPT_FILE, "utf8") : "";

  it("lit la liste, retire les CR, refuse un clone superficiel et se contrôle sur un chemin suivi", () => {
    expect(script).toContain("private-paths.txt");
    expect(script).toContain("is-shallow-repository");
    expect(script).toMatch(/\\r/);
    expect(script).toContain("package.json");
  });
});
