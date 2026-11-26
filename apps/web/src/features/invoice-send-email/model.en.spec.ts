import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import {
  LOCALE_OPTIONS,
  invoiceSentToast,
  reminderSentToast,
  sendDialogCopy,
  sendErrorMessage,
  validateSendForm,
} from "./model";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

const FRENCH_ACCENT = /[éèêàçùôî]/;

describe("validateSendForm en anglais", () => {
  it("adresse invalide : message anglais", () => {
    const errors = validateSendForm({ to: "x", locale: "en" });

    expect(errors).toEqual({ to: "Enter a valid email address." });
    expect(errors.to).not.toMatch(FRENCH_ACCENT);
  });

  it("adresse valide : aucune erreur", () => {
    expect(validateSendForm({ to: "a@b.fr", locale: "fr" })).toEqual({});
  });
});

describe("sendErrorMessage en anglais", () => {
  it("413 : PDF trop lourd, quel que soit le mode", () => {
    const expected = "The PDF is larger than 10 MB. Copy the payment link and send the invoice manually.";

    expect(sendErrorMessage(new ApiError(413), "invoice")).toBe(expected);
    expect(sendErrorMessage(new ApiError(413), "reminder")).toBe(expected);
  });

  it("autres erreurs selon le mode", () => {
    expect(sendErrorMessage(new ApiError(502), "invoice")).toBe(
      "Could not send the email. Check the SMTP configuration or try again.",
    );
    expect(sendErrorMessage(new Error("x"), "reminder")).toBe("Could not send the reminder. Try again.");
  });
});

describe("toasts d'envoi en anglais", () => {
  it("facture envoyée", () => {
    expect(invoiceSentToast("FA-1", "a@x.fr")).toBe("Invoice FA-1 sent to a@x.fr.");
  });

  it("relance envoyée", () => {
    expect(reminderSentToast("a@x.fr")).toBe("Reminder sent to a@x.fr.");
  });
});

describe("sendDialogCopy en anglais", () => {
  it("mode facture avec lien de paiement", () => {
    const copy = sendDialogCopy("invoice", { number: "FA-1", paid: false });

    expect(copy).toEqual({
      title: "Send invoice FA-1 by email",
      description: "The client will receive the invoice as a PDF and a payment link valid for 30 days.",
      summary: "Attachments: FA-1.pdf (Factur-X if available). Payment link included.",
      submit: "Send the email",
      pending: "Sending…",
    });
  });

  it("facture payée : pas de lien de paiement", () => {
    const copy = sendDialogCopy("invoice", { number: "FA-1", paid: true });

    expect(copy.description).toBe("The client will receive the invoice as a PDF.");
    expect(copy.summary).toBe("Attachments: FA-1.pdf (Factur-X if available).");
  });

  it("mode relance", () => {
    const copy = sendDialogCopy("reminder", { number: "FA-1", paid: false });

    expect(copy.title).toBe("Send a reminder to the client for invoice FA-1");
    expect(copy.submit).toBe("Send the reminder");
    expect(copy.summary).toBe("The payment link is included. The PDF is not attached.");
    for (const text of Object.values(copy)) expect(text).not.toMatch(FRENCH_ACCENT);
  });
});

describe("langue d'envoi par envoi", () => {
  it("garde les valeurs fr et en, avec le nom de chaque langue dans sa propre langue", () => {
    expect(LOCALE_OPTIONS.map((option) => option.value)).toEqual(["fr", "en"]);
    expect(LOCALE_OPTIONS.map((option) => option.label)).toEqual(["Français", "English"]);
  });
});
