import { describe, expect, it } from "vitest";
import { isDueDateRequired } from "./draft-issuance-facts";

// Exemptions de l'échéance obligatoire (D-16) : fonction pure, aucune base.

const line = (quantity: string, unitPrice: string, vatRate = "0.2") => ({ quantity, unitPrice, vatRate });

describe("isDueDateRequired (D-16)", () => {
  it("brouillon d'acompte : échéance non exigée (naît payée)", () => {
    expect(isDueDateRequired({ depositPaymentId: "pay-1", lines: [line("1", "100")] }, "NORMAL")).toBe(false);
  });

  it("net à payer nul couvert par une reprise (ligne négative) : non exigée", () => {
    const draft = { depositPaymentId: null, lines: [line("1", "100"), line("-1", "100")] };
    expect(isDueDateRequired(draft, "NORMAL")).toBe(false);
  });

  it("facture à 0 € sans ligne négative : exigée (comportement de la phase 3 conservé)", () => {
    expect(isDueDateRequired({ depositPaymentId: null, lines: [line("1", "0")] }, "NORMAL")).toBe(true);
  });

  it("facture ordinaire : exigée", () => {
    expect(isDueDateRequired({ depositPaymentId: null, lines: [line("2", "50")] }, "NORMAL")).toBe(true);
  });

  it("franchise en base avec reprises couvrant tout : non exigée", () => {
    const draft = { depositPaymentId: null, lines: [line("1", "100", "0"), line("-1", "100", "0")] };
    expect(isDueDateRequired(draft, "FRANCHISE")).toBe(false);
  });
});
