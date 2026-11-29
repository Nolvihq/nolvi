import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import {
  expiryMessage,
  formatExpiry,
  regenerateErrorMessage,
} from "@/features/invoice-pay-link/model";
import {
  PAYMENT_METHOD_OPTIONS,
  markPaidErrorMessage,
  markPaidSuccessMessage,
  paidNoticeText,
  paymentMethodLabel,
  validateMarkPaid,
} from "./model";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

const FRENCH_ACCENT = /[éèêàçùôî]/;
const BOUNDS = { today: "2026-10-18", issuedOn: "2026-10-01" };
const NOW = new Date("2027-01-01T12:00:00Z");

describe("validateMarkPaid en anglais", () => {
  it("date vide", () => {
    expect(validateMarkPaid({ date: "", method: "TRANSFER" }, BOUNDS)).toEqual({
      date: "The payment date is required.",
    });
  });

  it("date dans le futur", () => {
    expect(validateMarkPaid({ date: "2026-10-19", method: "TRANSFER" }, BOUNDS)).toEqual({
      date: "The payment date cannot be in the future.",
    });
  });

  it("date avant l'émission", () => {
    expect(validateMarkPaid({ date: "2026-09-30", method: "TRANSFER" }, BOUNDS)).toEqual({
      date: "The payment date cannot be before the issue date.",
    });
  });

  it("moyen vide", () => {
    expect(validateMarkPaid({ date: "2026-10-05", method: "" }, BOUNDS)).toEqual({
      method: "Choose a payment method.",
    });
  });

  it("formulaire valide : aucune erreur", () => {
    expect(validateMarkPaid({ date: "2026-10-05", method: "CHECK" }, BOUNDS)).toEqual({});
  });
});

describe("moyens de paiement en anglais", () => {
  it("options dans l'ordre, valeurs de l'API inchangées", () => {
    expect(PAYMENT_METHOD_OPTIONS).toEqual([
      { value: "TRANSFER", label: "Bank transfer" },
      { value: "CHECK", label: "Cheque" },
      { value: "OTHER", label: "Other" },
    ]);
  });

  it("paymentMethodLabel", () => {
    expect(paymentMethodLabel("TRANSFER")).toBe("Bank transfer");
  });
});

describe("textes de paiement en anglais", () => {
  it("bandeau payée avec moyen", () => {
    expect(paidNoticeText("2026-10-05T00:00:00.000Z", "TRANSFER")).toBe("Paid on 05/10/2026 · Bank transfer");
  });

  it("bandeau payée sans moyen", () => {
    expect(paidNoticeText("2026-10-05T00:00:00.000Z", null)).toBe("Paid on 05/10/2026");
  });

  it("toast de succès avec et sans numéro", () => {
    expect(markPaidSuccessMessage("FA-2026-0007")).toBe("Invoice FA-2026-0007 marked as paid.");
    expect(markPaidSuccessMessage(null)).toBe("Invoice marked as paid.");
  });
});

describe("markPaidErrorMessage en anglais", () => {
  it("403, 409, 400 puis erreur générique", () => {
    expect(markPaidErrorMessage(new ApiError(403))).toBe("Only the owner can mark an invoice as paid.");
    expect(markPaidErrorMessage(new ApiError(409))).toBe(
      "This invoice can no longer be marked as paid: it has a credit note or is already paid.",
    );
    expect(markPaidErrorMessage(new ApiError(400))).toBe("The payment date is not valid. Check it and try again.");
    expect(markPaidErrorMessage(new ApiError(500))).toBe("Could not record the payment. Try again.");
    expect(markPaidErrorMessage(new Error("réseau"))).toBe("Could not record the payment. Try again.");
  });

  it("aucun message ne contient de français", () => {
    for (const status of [400, 403, 409, 500]) {
      expect(markPaidErrorMessage(new ApiError(status))).not.toMatch(FRENCH_ACCENT);
    }
  });
});

describe("lien de paiement en anglais", () => {
  it("formatExpiry : date du jour Europe/Paris", () => {
    expect(formatExpiry("2027-01-30T22:59:00Z")).toBe("Valid until 30/01/2027.");
    expect(formatExpiry("2027-01-30T23:30:00Z")).toBe("Valid until 31/01/2027.");
  });

  it("expiryMessage : ambre quand l'expiration est proche, neutre sinon", () => {
    expect(expiryMessage("2027-01-04T10:00:00Z", NOW)).toEqual({
      tone: "amber",
      text: "Expires soon: valid until 04/01/2027.",
    });
    expect(expiryMessage("2027-01-30T22:59:00Z", NOW)).toEqual({
      tone: "neutral",
      text: "Valid until 30/01/2027.",
    });
  });

  it("regenerateErrorMessage : 409 puis erreur générique", () => {
    expect(regenerateErrorMessage(new ApiError(409))).toBe(
      "A payment is in progress on this link. Try again in a few minutes.",
    );
    expect(regenerateErrorMessage(new ApiError(500))).toBe("Could not regenerate the link. Try again.");
  });
});
