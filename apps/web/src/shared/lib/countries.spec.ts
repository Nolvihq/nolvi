import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { EU_COUNTRIES, countryName } from "./countries";

// Les noms de pays suivent la langue active (Intl.DisplayNames), lus à chaque accès.

function labelOf(code: string): string | undefined {
  return EU_COUNTRIES.find((c) => c.code === code)?.label;
}

describe("EU_COUNTRIES", () => {
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("garde les 27 codes, dont la France", () => {
    expect(EU_COUNTRIES).toHaveLength(27);
    expect(EU_COUNTRIES.map((c) => c.code)).toContain("FR");
  });

  it("nomme les pays en français par défaut", () => {
    expect(labelOf("FR")).toBe("France");
    expect(labelOf("NL")).toBe("Pays-Bas");
    expect(labelOf("GR")).toBe("Grèce");
    expect(labelOf("SE")).toBe("Suède");
  });

  it("nomme les pays en anglais après changement de langue, sans recharger la liste", async () => {
    await i18n.changeLanguage("en");
    expect(labelOf("NL")).toBe("Netherlands");
    expect(labelOf("GR")).toBe("Greece");
    expect(labelOf("DE")).toBe("Germany");
  });

  it("renvoie le code quand Intl ne connaît pas la région", () => {
    expect(countryName("ZZZZ")).toBe("ZZZZ");
  });

  it("garde label lisible après une copie en tableau (liste enrichie d'un pays hors UE)", () => {
    const options = [...EU_COUNTRIES, { code: "CH", label: "CH" }];
    expect(options.find((c) => c.code === "FR")?.label).toBe("France");
  });
});
