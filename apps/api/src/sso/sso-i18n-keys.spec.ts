import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SSO_ERROR_CODE } from "@nolvi/shared";
import { SSO_ERROR_I18N_KEY } from "./sso-input";

// WR-04 (revue 02.2) : les clés i18n des erreurs SSO sont des littéraux (AGENTS.md : aucune clé construite depuis une
// variable, sinon les gardes ne les voient pas). Chaque code d'erreur a sa clé, présente en français et en anglais.

type Catalogue = { [key: string]: string | Catalogue };

function readCatalogue(language: "fr" | "en"): Catalogue {
  const url = new URL(`../i18n/${language}/api.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as Catalogue;
}

function resolveKey(catalogue: Catalogue, key: string): unknown {
  return key
    .replace(/^api\./, "")
    .split(".")
    .reduce<unknown>((node, part) => (typeof node === "object" && node !== null ? (node as Catalogue)[part] : undefined), catalogue);
}

describe("clés i18n des erreurs SSO (WR-04)", () => {
  const codes = Object.values(SSO_ERROR_CODE);

  it.each(codes)("le code %s a une clé littérale, définie en français et en anglais", (code) => {
    const key = SSO_ERROR_I18N_KEY[code];

    expect(key).toBe("api.sso." + code);
    expect(typeof resolveKey(readCatalogue("fr"), key)).toBe("string");
    expect(typeof resolveKey(readCatalogue("en"), key)).toBe("string");
  });

  it("le service n'assemble aucune clé i18n depuis une variable", () => {
    const source = readFileSync(fileURLToPath(new URL("./sso.service.ts", import.meta.url)), "utf8");

    expect(source).not.toMatch(/i18nKey:\s*`/);
  });
});
