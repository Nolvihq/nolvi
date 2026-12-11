import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VatRegimeField } from "@/features/legal-identity-form/ui/vat-regime-field";
import { i18n } from "./index";
import { NAMESPACES } from "./resources";

const LOCALES_DIR = resolve(__dirname, "../../locales");

function namespacesOnDisk(lang: "fr" | "en"): string[] {
  return readdirSync(resolve(LOCALES_DIR, lang))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort();
}

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

describe("registre des catalogues", () => {
  it.each(["fr", "en"] as const)("enregistre exactement les fichiers de locales/%s", (lang) => {
    expect(namespacesOnDisk(lang)).toEqual([...NAMESPACES].sort());
  });

  it("enregistre le namespace einvoicing, rempli par la piste A (réglages)", () => {
    expect(NAMESPACES).toContain("einvoicing");
    expect(i18n.getResourceBundle("fr", "einvoicing")).toMatchObject({ nav: { label: "Facturation électronique" } });
    expect(i18n.getResourceBundle("en", "einvoicing")).toMatchObject({ nav: { label: "E-invoicing" } });
  });
});

describe("instance partagée", () => {
  it("démarre en fr et rend le libellé français de VatRegimeField", () => {
    const html = renderToStaticMarkup(<VatRegimeField value="NORMAL" onChange={vi.fn()} />);
    expect(i18n.language).toBe("fr");
    expect(html).toContain("Régime de TVA");
  });

  it("rend le libellé anglais après changeLanguage(en) puis restaure fr", async () => {
    await i18n.changeLanguage("en");
    const html = renderToStaticMarkup(<VatRegimeField value="NORMAL" onChange={vi.fn()} />);
    expect(html).toContain("VAT regime");
    expect(html).not.toContain("Régime de TVA");
    await i18n.changeLanguage("fr");
    expect(renderToStaticMarkup(<VatRegimeField value="NORMAL" onChange={vi.fn()} />)).toContain("Régime de TVA");
  });

  it("résout la mention de franchise en fr", () => {
    expect(i18n.t("vat:mention_franchise")).toBe("TVA non applicable, art. 293 B du CGI");
  });

  it("interpole le taux de TVA", () => {
    expect(i18n.t("vat:vat_rate", { rate: 20 })).toBe("TVA 20%");
  });
});
