import { describe, expect, it } from "vitest";
import { creditNoteRefundWarning } from "./model";

describe("creditNoteRefundWarning (WR-08)", () => {
  it("facture PAID -> avertissement de remboursement manuel", () => {
    expect(creditNoteRefundWarning("PAID")).toBe(
      "Cette facture est déjà payée : le remboursement est à effectuer manuellement.",
    );
  });

  it("facture ISSUED ou DRAFT -> aucun avertissement", () => {
    expect(creditNoteRefundWarning("ISSUED")).toBeNull();
    expect(creditNoteRefundWarning("DRAFT")).toBeNull();
  });
});
