import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { MAIL_DISABLED_REASON, MAIL_DISABLED_TOOLTIP, mailDisabledReason, mailDisabledTooltip } from "./model";

// Les copies SMTP sont lues à l'appel : la langue active à ce moment-là fait foi.

describe("entities/mail/model : copies SMTP", () => {
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("en français, le catalogue égale les références figées lues par les autres specs", () => {
    expect(mailDisabledReason()).toBe(MAIL_DISABLED_REASON);
    expect(mailDisabledTooltip()).toBe(MAIL_DISABLED_TOOLTIP);
  });

  describe("en anglais", () => {
    beforeEach(async () => {
      await i18n.changeLanguage("en");
    });

    it("dit que le SMTP n'est pas configuré et que le lien reste copiable", () => {
      expect(mailDisabledReason()).toBe("SMTP not configured");
      expect(mailDisabledTooltip()).toBe(
        "SMTP not configured: sending emails is turned off. You can still copy the link.",
      );
    });
  });
});
