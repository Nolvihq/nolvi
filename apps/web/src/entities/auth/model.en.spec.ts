import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SIGNUP_ERROR_CODE } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { AuthRequestError } from "@/shared/lib/auth";
import { authErrorMessage, newPasswordErrorMessage, resendOutcome } from "./model";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

describe("authErrorMessage en anglais", () => {
  it.each([
    ["INVALID_EMAIL_OR_PASSWORD", 401, "Incorrect email or password."],
    [
      "EMAIL_NOT_VERIFIED",
      403,
      "Your email address is not confirmed yet. Open the link you received by email.",
    ],
    [SIGNUP_ERROR_CODE.SIGNUP_CLOSED, 403, "Sign-up is closed on this instance."],
    [
      SIGNUP_ERROR_CODE.INSTALL_CODE_INVALID,
      403,
      "Incorrect install code. Read it again in the container logs: it changes at every restart until an account exists.",
    ],
    [SIGNUP_ERROR_CODE.CAPTCHA_INVALID, 400, "The anti-robot check failed. Try again."],
    [
      SIGNUP_ERROR_CODE.DISPOSABLE_EMAIL,
      400,
      "Disposable email addresses are not accepted. Use another address. If yours is legitimate, contact the instance administrator.",
    ],
    [
      SIGNUP_ERROR_CODE.TERMS_REQUIRED,
      400,
      "Accept the terms of use and the privacy policy to create an account.",
    ],
    ["PASSWORD_TOO_SHORT", 400, "The password must contain at least 8 characters."],
    ["PASSWORD_TOO_LONG", 400, "The password cannot exceed 128 characters."],
  ])("code %s donne le texte anglais", (code, status, expected) => {
    expect(authErrorMessage(new AuthRequestError(status, code))).toBe(expected);
  });

  it("un code inconnu donne le message générique anglais, jamais le texte du serveur", () => {
    expect(authErrorMessage(new AuthRequestError(500, "SOMETHING_NEW"))).toBe("Something went wrong. Try again.");
    expect(authErrorMessage(new TypeError("Failed to fetch"))).toBe("Something went wrong. Try again.");
  });

  it("le statut 429 donne le texte anglais de trop de tentatives", () => {
    expect(authErrorMessage(new AuthRequestError(429, null))).toBe("Too many attempts. Try again in a few minutes.");
  });

  it("même anti-énumération : un seul message pour un email inconnu et un mauvais mot de passe", () => {
    const message = authErrorMessage(new AuthRequestError(401, "INVALID_EMAIL_OR_PASSWORD"));
    expect(message).not.toMatch(/unknown|not found|no account|wrong password/i);
  });

  it("aucun texte anglais ne contient de tiret cadratin ni demi-cadratin", () => {
    const codes = [...Object.values(SIGNUP_ERROR_CODE), "INVALID_EMAIL_OR_PASSWORD", "PASSWORD_TOO_SHORT"];
    for (const code of codes) {
      expect(authErrorMessage(new AuthRequestError(400, code))).not.toMatch(/[–—]/);
    }
  });
});

describe("textes du nouveau mot de passe et du renvoi en anglais", () => {
  it("newPasswordErrorMessage suit la langue", () => {
    expect(newPasswordErrorMessage("MISMATCH")).toBe("The two passwords do not match.");
    expect(newPasswordErrorMessage("PASSWORD_TOO_SHORT")).toBe("The password must contain at least 8 characters.");
    expect(newPasswordErrorMessage("PASSWORD_TOO_LONG")).toBe("The password cannot exceed 128 characters.");
  });

  it("resendOutcome donne le texte anglais identique que le compte existe ou non", () => {
    const sent = "If this account is waiting for confirmation, a new email has just been sent.";
    expect(resendOutcome(null)).toEqual({ kind: "sent", message: sent });
    expect(resendOutcome(new AuthRequestError(404, null))).toEqual({ kind: "sent", message: sent });
  });
});
