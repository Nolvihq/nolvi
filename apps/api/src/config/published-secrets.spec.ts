import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findPublishedSecrets, PUBLISHED_DATABASE_PASSWORDS, PUBLISHED_SECRET_VALUES } from "./published-secrets";

// Garde de dérive (D-14) : un nouveau placeholder publié dans un .env.example pour une variable gardée doit
// figurer dans l'ensemble refusé, sinon il échapperait à la garde de production. Spec pure, lecture de texte.

const REPO_ROOT = resolve(__dirname, "../../../..");
const GUARDED_KEYS = Object.keys(PUBLISHED_SECRET_VALUES);
// Variables des blocs env de ci.yml qui sont des secrets gardés. DATABASE_URL (mot de passe « build ») et
// STRIPE_SECRET_KEY (non refusée, voir published-secrets.ts) n'en font pas partie.
const CI_SECRET_KEYS = ["BETTER_AUTH_SECRET", "PORTAL_JWT_SECRET", "WEBHOOK_ENCRYPTION_KEY", "PAYMENT_LINK_SECRET"];

function parseEnvFile(relativePath: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of readFileSync(resolve(REPO_ROOT, relativePath), "utf8").split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    entries[match[1]] = match[2].trim().replace(/^"(.*)"$/, "$1");
  }
  return entries;
}

function ciValues(): Array<[string, string]> {
  const text = readFileSync(resolve(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
  const values: Array<[string, string]> = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+([A-Z][A-Z0-9_]*):\s*(\S.*)$/.exec(line);
    if (match && CI_SECRET_KEYS.includes(match[1])) values.push([match[1], match[2].trim()]);
  }
  return values;
}

describe("valeurs publiées des .env.example (D-14)", () => {
  for (const file of [".env.example", "apps/api/.env.example"]) {
    it(`chaque secret gardé non vide de ${file} est refusé en production`, () => {
      // Arrange
      const env = parseEnvFile(file);
      // Act
      const unguarded = GUARDED_KEYS.filter((key) => (env[key] ?? "") !== "" && !PUBLISHED_SECRET_VALUES[key].includes(env[key]));
      // Assert
      expect(unguarded).toEqual([]);
    });

    it(`le mot de passe de DATABASE_URL de ${file}, s'il existe, est refusé en production`, () => {
      const url = parseEnvFile(file).DATABASE_URL;
      if (url === undefined || url === "") return;
      expect(PUBLISHED_DATABASE_PASSWORDS).toContain(decodeURIComponent(new URL(url).password));
      expect(findPublishedSecrets({ DATABASE_URL: url })).toEqual(["DATABASE_URL"]);
    });
  }

  it("la racine .env.example publie bien des secrets gardés (la spec lit le bon fichier)", () => {
    const env = parseEnvFile(".env.example");
    expect(findPublishedSecrets(env).length).toBeGreaterThanOrEqual(6);
  });
});

describe("valeurs de test publiques de ci.yml (D-14)", () => {
  it("chaque secret de test des blocs env de ci.yml est refusé en production", () => {
    // Arrange
    const values = ciValues();
    // Act
    const unguarded = values.filter(([key, value]) => !PUBLISHED_SECRET_VALUES[key].includes(value));
    // Assert
    expect(values.length).toBeGreaterThanOrEqual(CI_SECRET_KEYS.length);
    expect(unguarded).toEqual([]);
  });

  it("la clé de webhook en 64 « a » est refusée", () => {
    expect(PUBLISHED_SECRET_VALUES.WEBHOOK_ENCRYPTION_KEY).toContain("a".repeat(64));
  });
});
