import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { citedRefusalEntries, creditNoteDepositNotices, creditNoteRefundWarning } from "./model";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

const FRENCH_ACCENT = /[éèêàçùôî]/;
const plain = { sourceType: "TIME", quantity: "2.0000" } as const;
const deduction = { sourceType: "DEPOSIT", quantity: "-1.0000" } as const;

describe("creditNoteRefundWarning en anglais", () => {
  it("facture PAID : avertissement de remboursement manuel en anglais", () => {
    const warning = creditNoteRefundWarning("PAID");

    expect(warning).toBe("This invoice has already been paid: the refund must be made manually.");
    expect(warning).not.toMatch(FRENCH_ACCENT);
  });

  it("facture ISSUED : aucun avertissement", () => {
    expect(creditNoteRefundWarning("ISSUED")).toBeNull();
  });
});

describe("creditNoteDepositNotices en anglais", () => {
  it("acompte : notice de remboursement hors Kessel", () => {
    expect(creditNoteDepositNotices({ isDeposit: true, docType: "INVOICE", lines: [plain] })).toEqual([
      "The deposit will no longer be deductible. Refunding the client remains to be done outside Kessel.",
    ]);
  });

  it("facture portant des reprises : les acomptes redeviennent disponibles", () => {
    expect(creditNoteDepositNotices({ isDeposit: false, docType: "INVOICE", lines: [plain, deduction] })).toEqual([
      "The deposits deducted by this invoice will become available again.",
    ]);
  });
});

describe("citedRefusalEntries en anglais", () => {
  it("numéro : Invoice {number}, sans numéro : Draft, liens conservés", () => {
    expect(
      citedRefusalEntries([
        { id: "a", invoiceNumber: "FA-2026-0007" },
        { id: "b", invoiceNumber: null },
      ]),
    ).toEqual([
      { id: "a", label: "Invoice FA-2026-0007" },
      { id: "b", label: "Draft" },
    ]);
  });
});
