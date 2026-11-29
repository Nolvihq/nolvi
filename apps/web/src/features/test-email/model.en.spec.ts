import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import {
  SMTP_MISSING_BANNER,
  invalidEmailMessage,
  smtpMissingBanner,
  testEmailBody,
  testEmailResultMessage,
  testEmailTitle,
} from "./model";

// Les messages de la carte « Email de test » sont lus à l'appel : la langue active à ce moment-là fait foi.

describe("features/test-email/model", () => {
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("en français, le bandeau du catalogue égale la référence figée lue par la spec", () => {
    expect(smtpMissingBanner()).toBe(SMTP_MISSING_BANNER);
  });

  describe("en anglais", () => {
    beforeEach(async () => {
      await i18n.changeLanguage("en");
    });

    it("traduit le titre, le texte, le bandeau SMTP et l'adresse invalide", () => {
      expect(testEmailTitle()).toBe("Test email");
      expect(testEmailBody()).toBe("Send a test email to check the SMTP configuration.");
      expect(smtpMissingBanner()).toBe(
        "SMTP is not configured. Emails are not sent; links can still be copied. Set the SMTP_* variables of the server, then restart the API.",
      );
      expect(invalidEmailMessage()).toBe("Enter a valid email address.");
    });

    it("traduit le succès, le refus 403 et l'échec générique", () => {
      expect(testEmailResultMessage({ ok: true, to: "a@b.fr" })).toBe("Test email sent to a@b.fr.");
      expect(testEmailResultMessage({ ok: false, error: new ApiError(403) })).toBe(
        "Only the owner can send a test email.",
      );
      expect(testEmailResultMessage({ ok: false, error: new ApiError(502) })).toBe(
        "Could not send the email. Check the SMTP configuration or try again.",
      );
    });
  });
});
