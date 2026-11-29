import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { extractChangelogSection, normalizeTag } from "../scripts/release.mjs";

// Gardes de la release (phase 1 v1.4, OSS-03) : normalisation du tag (D-11), notes tirées de CHANGELOG.md, parité du
// compose de release avec le compose source (D-17). Lecture de fichiers uniquement : ni Docker, ni réseau.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

type ComposeService = { build?: unknown; image?: string; environment?: Record<string, unknown> };
type ComposeFile = { services: Record<string, ComposeService>; volumes?: Record<string, unknown> };

const readCompose = (rel: string): ComposeFile => parse(read(rel)) as ComposeFile;

describe("normalizeTag (D-11)", () => {
  it("normalise vX.Y et vX.Y.Z en X.Y.Z", () => {
    // Arrange
    const tags = ["v1.3", "v1.3.0", "v10.20.30"];

    // Act
    const versions = tags.map((tag) => normalizeTag(tag));

    // Assert
    expect(versions).toEqual(["1.3.0", "1.3.0", "10.20.30"]);
  });

  it.each(["1.3", "v1", "v1.3.0-rc1", "v1.3.0+build", "", "v1.3; rm -rf /"])("refuse le tag %j", (tag) => {
    expect(() => normalizeTag(tag)).toThrow();
  });
});

describe("extractChangelogSection", () => {
  const sample = [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "## [11.3.0] - 2030-01-01",
    "onze",
    "",
    "## [1.3.0-rc1] - 2026-11-01",
    "préversion",
    "",
    "## [1.3.0] - 2026-11-29",
    "",
    "### Added",
    "- trois",
    "",
    "## [1.2.0] — 2026-10-19",
    "",
    "### Added",
    "- deux",
    "",
    "## [1.1.0] — 2026-06-16",
    "",
    "## [1.0.0] — 2026-06-13",
    "- un",
    "",
    "[Unreleased]: https://example.test",
  ].join("\r\n");

  it("rend le corps de la section, titre à tiret simple ou à tiret long, en LF comme en CRLF", () => {
    // Act
    const current = extractChangelogSection(sample, "1.3.0");
    const previous = extractChangelogSection(sample.replace(/\r\n/g, "\n"), "1.2.0");

    // Assert
    expect(current.split(/\r?\n/)).toEqual(["### Added", "- trois"]);
    expect(previous.split(/\r?\n/)).toEqual(["### Added", "- deux"]);
  });

  it("ne confond pas 1.3.0 avec 1.3.0-rc1 ni avec 11.3.0", () => {
    const body = extractChangelogSection(sample, "1.3.0");

    expect(body).not.toContain("préversion");
    expect(body).not.toContain("onze");
  });

  it("échoue sur une section absente ou vide", () => {
    expect(() => extractChangelogSection(sample, "9.9.9")).toThrow();
    expect(() => extractChangelogSection(sample, "1.1.0")).toThrow();
  });

  it("le vrai CHANGELOG.md a une section 1.3.0 non vide et garde la section Unreleased", () => {
    // Arrange
    const changelog = read("CHANGELOG.md");

    // Act
    const body = extractChangelogSection(changelog, "1.3.0");

    // Assert
    expect(body.length).toBeGreaterThan(0);
    expect(changelog).toMatch(/^## \[Unreleased\]\s*$/m);
  });
});

describe("image facturx (D-15)", () => {
  it("copie uv depuis un tag de release épinglé x.y.z, jamais depuis un tag flottant", () => {
    // Arrange : lignes hors commentaires, LF comme CRLF.
    const lines = read("services/facturx/Dockerfile")
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line));

    // Act
    const uvSources = lines.filter((line) => line.includes("ghcr.io/astral-sh/uv"));

    // Assert
    expect(uvSources).toHaveLength(1);
    expect(uvSources[0]).toMatch(/ghcr\.io\/astral-sh\/uv:\d+\.\d+\.\d+\s/);
    expect(lines.filter((line) => /astral-sh\/uv:latest/.test(line))).toEqual([]);
  });
});

describe("docker-compose.release.yml (D-17)", () => {
  const source = readCompose("docker-compose.yml");
  const release = readCompose("docker-compose.release.yml");

  it("n'a aucune clé build et les mêmes services que docker-compose.yml", () => {
    const withBuild = Object.entries(release.services)
      .filter(([, service]) => service.build !== undefined)
      .map(([name]) => name);

    expect(withBuild).toEqual([]);
    expect(Object.keys(release.services).sort()).toEqual(Object.keys(source.services).sort());
  });

  it("chaque service construit dans le compose source tire l'image publiée de la version KESSEL_IMAGE_TAG", () => {
    const built = Object.entries(source.services).filter(([, service]) => service.build !== undefined);

    expect(built.length).toBeGreaterThan(0);
    for (const [name] of built) {
      expect(release.services[name]?.image, name).toBe(`ghcr.io/assinscreedfc/kessel-${name}:\${KESSEL_IMAGE_TAG:-latest}`);
    }
  });

  it("garde les mêmes clés d'environnement pour l'api et les mêmes volumes", () => {
    const keys = (file: ComposeFile): string[] => Object.keys(file.services.api?.environment ?? {}).sort();

    expect(keys(release)).toEqual(keys(source));
    expect(keys(release).length).toBeGreaterThan(0);
    expect(Object.keys(release.volumes ?? {}).sort()).toEqual(Object.keys(source.volumes ?? {}).sort());
  });
});
