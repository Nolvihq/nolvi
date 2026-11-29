import { describe, expect, it } from "vitest";
import { depositLabelLocale, formatDepositAmount } from "./deposit-labels.i18n";

describe("depositLabelLocale", () => {
  it.each([
    ["en", "en"],
    ["en-GB", "en"],
    ["EN-us", "en"],
    ["fr", "fr"],
    ["de", "fr"],
    ["english", "fr"],
    ["", "fr"],
    [null, "fr"],
    [undefined, "fr"],
  ] as const)("%s donne %s", (input, expected) => {
    expect(depositLabelLocale(input)).toBe(expected);
  });
});

describe("formatDepositAmount", () => {
  it("fr : espaces, virgule, euro après le montant, négatif", () => {
    expect(formatDepositAmount("1234567.5", "fr")).toBe("1 234 567,50 €");
    expect(formatDepositAmount("-12.00", "fr")).toBe("-12,00 €");
  });

  it("en : virgules, point, euro avant le montant, négatif", () => {
    expect(formatDepositAmount("1234567.5", "en")).toBe("€1,234,567.50");
    expect(formatDepositAmount("-12.00", "en")).toBe("-€12.00");
  });
});
