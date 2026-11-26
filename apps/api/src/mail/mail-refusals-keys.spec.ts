import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Refus de mail.controller.ts et invoice-email.service.ts (I18N-01) : chaque clé `mail.*` du code existe en fr et en
// en, le français du catalogue est celui du message conservé dans le corps (un client français reçoit le même texte
// qu'avant), et aucune clé du catalogue n'est orpheline.

const here = dirname(fileURLToPath(import.meta.url));
const apiSrc = join(here, "..");
const read = (path: string): string => readFileSync(path, "utf8");
const catalogue = (lang: "fr" | "en"): Record<string, string> =>
  JSON.parse(read(join(apiSrc, "i18n", lang, "mail.json"))) as Record<string, string>;

const SOURCES = [join(here, "mail.controller.ts"), join(apiSrc, "invoices", "invoice-email.service.ts")];
const sourceText = SOURCES.map(read).join("\n");
const usedKeys = [...new Set([...sourceText.matchAll(/i18nKey:\s*"mail\.(\w+)"/g)].map((match) => match[1] as string))].sort();
const fr = catalogue("fr");
const en = catalogue("en");

describe("clés mail.* des refus d'email", () => {
  it("le code utilise au moins une clé et toutes existent en fr et en", () => {
    expect(usedKeys.length).toBeGreaterThan(0);
    for (const key of usedKeys) {
      expect(fr[key], key).toBeTypeOf("string");
      expect(en[key], key).toBeTypeOf("string");
    }
  });

  it("aucune clé du catalogue n'est orpheline et fr et en portent les mêmes clés", () => {
    expect(Object.keys(fr).sort()).toEqual(usedKeys);
    expect(Object.keys(en).sort()).toEqual(usedKeys);
  });

  it("le français du catalogue est le message conservé dans le code", () => {
    for (const key of usedKeys) expect(sourceText, key).toContain(JSON.stringify(fr[key]));
  });

  it("l'anglais est traduit, en en-GB sans tiret long", () => {
    for (const key of usedKeys) {
      expect(en[key], key).not.toBe(fr[key]);
      expect(en[key], key).not.toMatch(/[–—]/);
    }
  });
});
