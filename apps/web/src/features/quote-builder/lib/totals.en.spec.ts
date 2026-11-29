import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { formatEur, formatGrandTotal, formatLineTotal } from "./totals";

// Montants du devis en anglais (I18N-01) : mise en forme en-GB, par `@/shared/lib/format`.

describe("totals du devis en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("formate le total d'une ligne en EUR britannique", () => {
    expect(formatLineTotal("3", "12.35")).toBe("€37.05");
  });

  it("formate le grand total optimiste avec le séparateur de milliers", () => {
    expect(formatGrandTotal([{ quantity: "2", unitPrice: "1500" }])).toBe("€3,000.00");
  });

  it("formate le total serveur tel quel", () => {
    expect(formatEur("37.15")).toBe("€37.15");
  });
});
