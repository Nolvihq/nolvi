import { describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { formatFileSize, formatMoney } from "./format";

// Intl fr sépare les milliers et le symbole par des espaces insécables : on normalise avant de comparer.
function plain(value: string): string {
  return value.replace(/[  ]/g, " ");
}

// test-setup.ts remet fr après chaque test.
describe("formatMoney", () => {
  it("formate en français par défaut", () => {
    expect(plain(formatMoney(123456, "EUR"))).toBe("1 234,56 €");
  });

  it("formate en anglais britannique après changement de langue", async () => {
    await i18n.changeLanguage("en");
    expect(formatMoney(123456, "EUR")).toBe("€1,234.56");
    expect(formatMoney(1000, "USD")).toBe("US$10.00");
  });

  it("ne rend jamais le formateur de l'autre langue après deux bascules", async () => {
    await i18n.changeLanguage("en");
    expect(formatMoney(123456, "EUR")).toBe("€1,234.56");
    await i18n.changeLanguage("fr");
    expect(plain(formatMoney(123456, "EUR"))).toBe("1 234,56 €");
    await i18n.changeLanguage("en");
    expect(formatMoney(123456, "EUR")).toBe("€1,234.56");
  });

  it("retombe sur EUR quand la devise est vide", () => {
    expect(plain(formatMoney(100, ""))).toBe("1,00 €");
  });
});

describe("formatFileSize", () => {
  it("garde les unités françaises en fr", () => {
    expect(formatFileSize(512)).toBe("512 o");
    expect(formatFileSize(2048)).toBe("2 Ko");
    expect(formatFileSize(3 * 1024 * 1024)).toBe("3.0 Mo");
  });

  it("utilise B, KB et MB en anglais", async () => {
    await i18n.changeLanguage("en");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2 KB");
    expect(formatFileSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
