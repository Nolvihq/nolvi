import { describe, expect, it } from "vitest";
import { citedRefusalEntries, creditNoteDepositNotices } from "./model";

describe("creditNoteDepositNotices (D-20, D-21)", () => {
  const plain = { sourceType: "TIME", quantity: "2.0000" } as const;
  const deduction = { sourceType: "DEPOSIT", quantity: "-1.0000" } as const;

  it("acompte -> l'acompte ne sera plus déductible, sans mention d'un remboursement manuel (D-07)", () => {
    expect(creditNoteDepositNotices({ isDeposit: true, docType: "INVOICE", lines: [plain] })).toEqual([
      "L'acompte ne sera plus déductible.",
    ]);
  });

  it("facture portant des reprises -> les acomptes redeviennent disponibles", () => {
    expect(creditNoteDepositNotices({ isDeposit: false, docType: "INVOICE", lines: [plain, deduction] })).toEqual([
      "Les acomptes déduits par cette facture redeviendront disponibles.",
    ]);
  });

  it("ancienne ligne BUDGET négative -> reprise reconnue", () => {
    const legacy = { sourceType: "BUDGET", quantity: "-1.0000" } as const;
    expect(creditNoteDepositNotices({ isDeposit: false, docType: "INVOICE", lines: [legacy] })).toHaveLength(1);
  });

  it("autre facture -> aucune notice", () => {
    expect(creditNoteDepositNotices({ isDeposit: false, docType: "INVOICE", lines: [plain] })).toEqual([]);
  });
});

describe("citedRefusalEntries (D-20)", () => {
  it("numéro -> Facture {numéro}, sans numéro -> Brouillon, liens conservés", () => {
    expect(
      citedRefusalEntries([
        { id: "a", invoiceNumber: "FA-2026-0007" },
        { id: "b", invoiceNumber: null },
      ]),
    ).toEqual([
      { id: "a", label: "Facture FA-2026-0007" },
      { id: "b", label: "Brouillon" },
    ]);
  });

  it("liste vide -> liste vide", () => {
    expect(citedRefusalEntries([])).toEqual([]);
  });
});
