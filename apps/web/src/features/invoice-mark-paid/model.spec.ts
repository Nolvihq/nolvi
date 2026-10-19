import { describe, expect, it } from "vitest";
import {
  PAYMENT_METHOD_OPTIONS,
  markPaidSuccessMessage,
  paidNoticeText,
  paymentMethodLabel,
  todayParisYmd,
  toMarkPaidInput,
  validateMarkPaid,
} from "./model";

const BOUNDS = { today: "2026-10-18", issuedOn: "2026-10-01" };

describe("todayParisYmd", () => {
  it("bascule sur le jour suivant après minuit Europe/Paris", () => {
    expect(todayParisYmd(new Date("2026-10-18T23:30:00Z"))).toBe("2026-10-19");
  });
});

describe("validateMarkPaid", () => {
  it("date vide -> date requise", () => {
    expect(validateMarkPaid({ date: "", method: "TRANSFER" }, BOUNDS)).toEqual({
      date: "Date de paiement requise.",
    });
  });

  it("date dans le futur -> refusée", () => {
    expect(validateMarkPaid({ date: "2026-10-19", method: "TRANSFER" }, BOUNDS)).toEqual({
      date: "La date de paiement ne peut pas être dans le futur.",
    });
  });

  it("date avant l'émission -> refusée", () => {
    expect(validateMarkPaid({ date: "2026-09-30", method: "TRANSFER" }, BOUNDS)).toEqual({
      date: "La date de paiement ne peut pas précéder la date d'émission.",
    });
  });

  it("moyen vide -> à choisir", () => {
    expect(validateMarkPaid({ date: "2026-10-05", method: "" }, BOUNDS)).toEqual({
      method: "Choisissez un moyen de paiement.",
    });
  });

  it("formulaire valide -> aucune erreur", () => {
    expect(validateMarkPaid({ date: "2026-10-05", method: "CHECK" }, BOUNDS)).toEqual({});
  });

  it("bornes incluses : jour d'émission et aujourd'hui acceptés", () => {
    expect(validateMarkPaid({ date: "2026-10-01", method: "OTHER" }, BOUNDS)).toEqual({});
    expect(validateMarkPaid({ date: "2026-10-18", method: "OTHER" }, BOUNDS)).toEqual({});
  });

  it("sans date d'émission connue -> seule la borne future s'applique", () => {
    expect(validateMarkPaid({ date: "2020-01-01", method: "OTHER" }, { today: "2026-10-18", issuedOn: null })).toEqual(
      {},
    );
  });
});

describe("toMarkPaidInput", () => {
  it("date -> ISO minuit UTC + moyen", () => {
    expect(toMarkPaidInput({ date: "2026-10-05", method: "CHECK" })).toEqual({
      paidAt: "2026-10-05T00:00:00.000Z",
      method: "CHECK",
    });
  });
});

describe("moyens de paiement", () => {
  it("options dans l'ordre Virement, Chèque, Autre", () => {
    expect(PAYMENT_METHOD_OPTIONS).toEqual([
      { value: "TRANSFER", label: "Virement" },
      { value: "CHECK", label: "Chèque" },
      { value: "OTHER", label: "Autre" },
    ]);
  });

  it("paymentMethodLabel", () => {
    expect(paymentMethodLabel("TRANSFER")).toBe("Virement");
    expect(paymentMethodLabel("CHECK")).toBe("Chèque");
    expect(paymentMethodLabel("OTHER")).toBe("Autre");
  });
});

describe("paidNoticeText", () => {
  it("avec moyen", () => {
    expect(paidNoticeText("2026-10-05T00:00:00.000Z", "TRANSFER")).toBe("Payée le 05/10/2026 · Virement");
  });

  it("sans moyen (Stripe ou historique)", () => {
    expect(paidNoticeText("2026-10-05T00:00:00.000Z", null)).toBe("Payée le 05/10/2026");
  });
});

describe("markPaidSuccessMessage", () => {
  it("avec numéro", () => {
    expect(markPaidSuccessMessage("FA-2026-0007")).toBe("Facture FA-2026-0007 marquée comme payée.");
  });

  it("sans numéro", () => {
    expect(markPaidSuccessMessage(null)).toBe("Facture marquée comme payée.");
  });
});
