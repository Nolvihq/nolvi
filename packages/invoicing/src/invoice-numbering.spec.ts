import { describe, expect, it } from "vitest";
import { formatInvoiceNumber } from "./invoice-numbering";

// Tests unitaires purs du formateur de numéro légal (INV-04). Zéro I/O.
// Le format FR est FA-YYYY-NNNN (factures) / AV-YYYY-NNNN (avoirs), séquence sur 4 chiffres zero-paddée.
describe("formatInvoiceNumber (pure)", () => {
  it("formate une facture FA avec padding 4 chiffres", () => {
    expect(formatInvoiceNumber("FA", 2026, 1)).toBe("FA-2026-0001");
  });

  it("formate un avoir AV avec padding 4 chiffres", () => {
    expect(formatInvoiceNumber("AV", 2026, 42)).toBe("AV-2026-0042");
  });

  it("ne tronque pas les numéros >= 10000 (padding minimum, pas maximum)", () => {
    expect(formatInvoiceNumber("FA", 2026, 12345)).toBe("FA-2026-12345");
  });
});
