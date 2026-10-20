import { describe, expect, it } from "vitest";
import {
  MAIL_DISABLED_REASON,
  MAIL_DISABLED_TOOLTIP,
  defaultMailLocale,
  isMailActionDisabled,
  isValidEmail,
} from "./model";

describe("constantes SMTP", () => {
  it("reprend les copies de l'UI-SPEC", () => {
    expect(MAIL_DISABLED_REASON).toBe("SMTP non configuré");
    expect(MAIL_DISABLED_TOOLTIP).toBe(
      "SMTP non configuré : l'envoi d'emails est désactivé. Vous pouvez toujours copier le lien.",
    );
  });
});

describe("isMailActionDisabled (fail-closed)", () => {
  it("désactivé pendant le chargement", () => {
    expect(isMailActionDisabled({ isLoading: true })).toBe(true);
  });
  it("désactivé en erreur", () => {
    expect(isMailActionDisabled({ isError: true })).toBe(true);
  });
  it("désactivé quand non configuré", () => {
    expect(isMailActionDisabled({ data: { configured: false } })).toBe(true);
  });
  it("désactivé sans donnée", () => {
    expect(isMailActionDisabled({})).toBe(true);
  });
  it("actif quand configuré", () => {
    expect(isMailActionDisabled({ data: { configured: true } })).toBe(false);
  });
});

describe("isValidEmail", () => {
  it("accepte une adresse valide", () => {
    expect(isValidEmail("a@b.fr")).toBe(true);
  });
  it.each(["a@b", "", "a b@c.fr"])("refuse %j", (value) => {
    expect(isValidEmail(value)).toBe(false);
  });
});

describe("defaultMailLocale", () => {
  it("garde en", () => {
    expect(defaultMailLocale("en")).toBe("en");
  });
  it.each(["fr", null, undefined, "de"])("repli fr pour %j", (value) => {
    expect(defaultMailLocale(value)).toBe("fr");
  });
});
