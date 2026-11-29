import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Validation Nyquist 07.1 : 06 IN-05 (une seule forme de journal d'erreur, reconcile sans paramètre) et 07.1-19 R5.
// Le comportement de formatLoggedError lui-même est couvert par packages/auth/src/describe-error.spec.ts.

const SRC = join(__dirname, "..");
// Copie en ligne du formatage "Nom CODE" : ce qu'il faut remplacer par formatLoggedError.
const INLINE_COPY = /code\s*\?\s*`\$\{name\}\s+\$\{code\}`/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".spec.ts") ? [path] : [];
  });
}

describe("journaux d'erreur (06 IN-05, 07.1-19 R5)", () => {
  it("aucune copie en ligne du formatage 'Nom CODE' ne reste dans apps/api/src", () => {
    const offenders = sourceFiles(SRC).filter((file) => INLINE_COPY.test(readFileSync(file, "utf8")));

    expect(offenders).toEqual([]);
  });

  it("la détection voit une copie en ligne (le garde peut échouer)", () => {
    expect(INLINE_COPY.test("log(`${code ? `${name} ${code}` : name}`)")).toBe(true);
  });

  it("reconcile des deux services ne prend plus de paramètre _now", () => {
    for (const file of ["transmission-outbox.service.ts", "collection-notice.service.ts"]) {
      const source = readFileSync(join(__dirname, file), "utf8");

      expect(source, file).toMatch(/async reconcile\(\s*\)/);
      expect(source, file).not.toMatch(/reconcile\([^)]*_now/);
    }
  });
});
