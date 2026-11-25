import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { i18n } from "./index";
import { NAMESPACES } from "./resources";

const LOCALES_DIR = resolve(__dirname, "../../locales");

function namespacesOnDisk(lang: "fr" | "en"): string[] {
  return readdirSync(resolve(LOCALES_DIR, lang))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort();
}

function flatten(value: unknown, prefix = ""): Record<string, string> {
  if (typeof value === "string") return { [prefix]: value };
  const out: Record<string, string> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    Object.assign(out, flatten(child, prefix ? `${prefix}.${key}` : key));
  }
  return out;
}

describe("registre des catalogues du portail", () => {
  it.each(["fr", "en"] as const)("enregistre exactement les fichiers de locales/%s", (lang) => {
    expect(namespacesOnDisk(lang)).toEqual([...NAMESPACES].sort());
  });

  it("ne garde aucun ancien catalogue à plat dans locales/", () => {
    expect(readdirSync(LOCALES_DIR).filter((file) => file.endsWith(".json"))).toEqual([]);
  });

  it.each(NAMESPACES)("expose les mêmes clés en fr et en pour %s", (ns) => {
    const keys = (lang: string) => Object.keys(flatten(i18n.getResourceBundle(lang, ns))).sort();
    expect(keys("en")).toEqual(keys("fr"));
  });
});

describe("instance partagée du portail", () => {
  it("démarre en fr et traduit le titre du tableau de bord dans les deux langues", async () => {
    expect(i18n.language).toBe("fr");
    expect(i18n.t("portal:dashboard.title")).toBe("Votre espace client");
    await i18n.changeLanguage("en");
    expect(i18n.t("portal:dashboard.title")).toBe("Your client portal");
    expect(i18n.t("common:app.title")).toBe("Your client space · Kessel");
  });
});
