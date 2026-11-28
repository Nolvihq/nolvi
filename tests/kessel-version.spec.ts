import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Garde de dérive de KESSEL_VERSION (07.1 IN-09). La constante est incrémentée à la main avec le tag de release ; ce
// test échoue quand un tag `v*` existe avec une version plus haute que la constante (tag posé, constante oubliée).
// Lecture seule de git : sans dépôt git ou sans tag (clone CI superficiel), la comparaison est ignorée.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION_FILE = join(ROOT, "packages", "shared", "src", "version.ts");

type Version = readonly [number, number, number];

/** `v1.2` ou `1.3.0` en triplet ; null pour toute autre forme (tag de préversion, par exemple). */
function parseVersion(text: string): Version | null {
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function declaredVersion(): string {
  const match = /export const KESSEL_VERSION = "([^"]+)"/.exec(readFileSync(VERSION_FILE, "utf8"));
  if (!match) throw new Error("KESSEL_VERSION introuvable dans packages/shared/src/version.ts");
  return match[1];
}

function releaseTags(): string[] {
  try {
    const output = execFileSync("git", ["tag", "--list", "v*"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return output.split(/\r?\n/).filter((tag) => tag !== "");
  } catch {
    return [];
  }
}

describe("parseVersion et compareVersions", () => {
  it("lit un tag v1.2 et une version 1.3.0, refuse une préversion", () => {
    expect(parseVersion("v1.2")).toEqual([1, 2, 0]);
    expect(parseVersion("1.3.0")).toEqual([1, 3, 0]);
    expect(parseVersion("v1.4.0-rc1")).toBeNull();
  });

  it("ordonne par majeure, mineure puis correctif", () => {
    expect(compareVersions([1, 3, 0], [1, 2, 9])).toBeGreaterThan(0);
    expect(compareVersions([1, 3, 0], [1, 3, 0])).toBe(0);
    expect(compareVersions([1, 2, 0], [1, 10, 0])).toBeLessThan(0);
  });
});

describe("KESSEL_VERSION", () => {
  it("est une version x.y.z", () => {
    expect(parseVersion(declaredVersion())).not.toBeNull();
  });

  it("n'est pas en retard sur le dernier tag de release v*", () => {
    const declared = parseVersion(declaredVersion());
    const tags = releaseTags()
      .map((tag) => ({ tag, version: parseVersion(tag) }))
      .filter((entry): entry is { tag: string; version: Version } => entry.version !== null);
    if (declared === null || tags.length === 0) return;

    const latest = tags.reduce((best, entry) => (compareVersions(entry.version, best.version) > 0 ? entry : best));

    expect(
      compareVersions(declared, latest.version),
      `KESSEL_VERSION (${declaredVersion()}) est plus ancienne que le tag ${latest.tag} : incrémentez packages/shared/src/version.ts`,
    ).toBeGreaterThanOrEqual(0);
  });
});
