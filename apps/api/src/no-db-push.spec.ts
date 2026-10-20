import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Garde de non-régression D-11 : `prisma db push` est interdit partout (schéma appliqué par
// `migrate deploy` uniquement). Seule exception : migrate-baseline.spec.ts, qui simule une
// instance v1.2 créée en db push. Une réintroduction dans la config, un script ou une spec
// masquerait une migration manquante.

export const DB_PUSH_PATTERN = /\bdb\s+push\b|["']db["']\s*,\s*["']push["']|prisma:push|accept-data-loss/;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SCANNED_DIRS = ["apps", "packages", "scripts", "tests", ".github"];
const SCANNED_FILES = ["docker-compose.yml"];
const IGNORED_DIRS = new Set(["node_modules", "dist", ".nx", "__snapshots__", "coverage"]);
const SCANNED_EXTENSIONS = new Set([".ts", ".tsx", ".mjs", ".js", ".cjs", ".sh", ".json", ".yml", ".yaml"]);
const SCANNED_BASENAMES = new Set(["Dockerfile"]);
const ALLOWED_PATHS = new Set(["apps/api/src/migrate-baseline.spec.ts", "apps/api/src/no-db-push.spec.ts"]);
const COMMENT_LINE = /^\s*(\/\/|#|\*|\/\*)/;

export function isViolation(line: string): boolean {
  return !COMMENT_LINE.test(line) && DB_PUSH_PATTERN.test(line);
}

function shouldScan(name: string): boolean {
  if (SCANNED_BASENAMES.has(name)) return true;
  const dot = name.lastIndexOf(".");
  return dot >= 0 && SCANNED_EXTENSIONS.has(name.slice(dot));
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) yield* walk(resolve(dir, entry.name));
    } else if (shouldScan(entry.name)) {
      yield resolve(dir, entry.name);
    }
  }
}

function findViolations(): string[] {
  const files: string[] = [];
  for (const d of SCANNED_DIRS) {
    const abs = resolve(ROOT, d);
    if (statSync(abs, { throwIfNoEntry: false })?.isDirectory()) files.push(...walk(abs));
  }
  for (const f of SCANNED_FILES) {
    const abs = resolve(ROOT, f);
    if (statSync(abs, { throwIfNoEntry: false })?.isFile()) files.push(abs);
  }
  const violations: string[] = [];
  for (const file of files) {
    const rel = relative(ROOT, file).split(sep).join("/");
    if (ALLOWED_PATHS.has(rel)) continue;
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (isViolation(line)) violations.push(`${rel}:${i + 1}`);
      });
  }
  return violations;
}

describe("garde anti db push (D-11)", () => {
  it("détecte les formes d'invocation interdites", () => {
    expect(isViolation('run("prisma db push")')).toBe(true);
    expect(isViolation('args: ["db", "push", "--schema"]')).toBe(true);
    expect(isViolation('"prisma:push": "prisma db push"')).toBe(true);
    expect(isViolation("--accept-data-loss")).toBe(true);
  });

  it("ignore les usages légitimes et les commentaires", () => {
    expect(isViolation("prisma migrate deploy")).toBe(false);
    expect(isViolation("pushNotification(user)")).toBe(false);
    expect(isViolation("// ancien db push")).toBe(false);
    expect(isViolation("  # db push supprimé")).toBe(false);
    expect(isViolation(" * db push")).toBe(false);
  });

  it("aucun db push dans le dépôt hors exception documentée", () => {
    expect(findViolations()).toEqual([]);
  });
});
