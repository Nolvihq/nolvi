import MailChecker from "mailchecker";
import { describe, expect, it } from "vitest";
import { decideSignupGate, isDisposableEmail, type SignupGateInput } from "./signup-gate";

const ALLOWED_OPEN: SignupGateInput = {
  mode: "open",
  userCount: 3,
  installCode: undefined,
  installCodeCheck: "invalid",
  captcha: "off",
  emailDisposable: false,
  acceptTerms: true,
  passwordLength: 12,
};

const FIRST_CLOSED: SignupGateInput = {
  ...ALLOWED_OPEN,
  mode: "closed",
  userCount: 0,
  installCode: "ABCD-EFGH",
  installCodeCheck: "valid",
};

describe("decideSignupGate", () => {
  const cases: [string, SignupGateInput, { status: string; code: string } | null][] = [
    ["mode ouvert, tout en règle", ALLOWED_OPEN, null],
    ["mode ouvert sans aucun compte : aucun code exigé", { ...ALLOWED_OPEN, userCount: 0 }, null],
    ["mode fermé, premier compte avec code valide", FIRST_CLOSED, null],
    ["mode fermé avec des comptes", { ...FIRST_CLOSED, userCount: 1 }, { status: "FORBIDDEN", code: "SIGNUP_CLOSED" }],
    ["mode fermé, premier compte, code faux", { ...FIRST_CLOSED, installCodeCheck: "invalid" }, { status: "FORBIDDEN", code: "INSTALL_CODE_INVALID" }],
    ["mode fermé, premier compte, code réservé", { ...FIRST_CLOSED, installCodeCheck: "reserved" }, { status: "FORBIDDEN", code: "INSTALL_CODE_INVALID" }],
    ["mot de passe de 7 caractères", { ...FIRST_CLOSED, passwordLength: 7 }, { status: "BAD_REQUEST", code: "PASSWORD_TOO_SHORT" }],
    ["mot de passe de 129 caractères", { ...FIRST_CLOSED, passwordLength: 129 }, { status: "BAD_REQUEST", code: "PASSWORD_TOO_LONG" }],
    ["mot de passe trop court l'emporte sur un code faux", { ...FIRST_CLOSED, passwordLength: 3, installCodeCheck: "invalid" }, { status: "BAD_REQUEST", code: "PASSWORD_TOO_SHORT" }],
    ["captcha invalide", { ...ALLOWED_OPEN, captcha: "invalid" }, { status: "FORBIDDEN", code: "CAPTCHA_INVALID" }],
    ["captcha valide", { ...ALLOWED_OPEN, captcha: "valid" }, null],
    ["domaine jetable", { ...ALLOWED_OPEN, emailDisposable: true }, { status: "BAD_REQUEST", code: "DISPOSABLE_EMAIL" }],
    ["acceptTerms absent", { ...ALLOWED_OPEN, acceptTerms: undefined }, { status: "BAD_REQUEST", code: "TERMS_REQUIRED" }],
    ["acceptTerms faux", { ...ALLOWED_OPEN, acceptTerms: false }, { status: "BAD_REQUEST", code: "TERMS_REQUIRED" }],
    ["acceptTerms en chaîne \"true\"", { ...ALLOWED_OPEN, acceptTerms: "true" }, { status: "BAD_REQUEST", code: "TERMS_REQUIRED" }],
  ];

  it.each(cases)("%s", (_label, input, expected) => {
    const decision = decideSignupGate(input);

    if (expected === null) {
      expect(decision).toEqual({ allowed: true });
    } else {
      expect(decision).toMatchObject({ allowed: false, ...expected });
    }
  });

  it("mode fermé avec comptes l'emporte sur un captcha invalide", () => {
    const decision = decideSignupGate({ ...FIRST_CLOSED, userCount: 2, captcha: "invalid" });

    expect(decision).toMatchObject({ allowed: false, code: "SIGNUP_CLOSED" });
  });

  it("code faux l'emporte sur un captcha invalide", () => {
    const decision = decideSignupGate({ ...FIRST_CLOSED, installCodeCheck: "invalid", captcha: "invalid" });

    expect(decision).toMatchObject({ allowed: false, code: "INSTALL_CODE_INVALID" });
  });

  it("captcha invalide l'emporte sur un domaine jetable", () => {
    const decision = decideSignupGate({ ...ALLOWED_OPEN, captcha: "invalid", emailDisposable: true });

    expect(decision).toMatchObject({ allowed: false, code: "CAPTCHA_INVALID" });
  });

  it("domaine jetable l'emporte sur l'acceptation manquante", () => {
    const decision = decideSignupGate({ ...ALLOWED_OPEN, emailDisposable: true, acceptTerms: false });

    expect(decision).toMatchObject({ allowed: false, code: "DISPOSABLE_EMAIL" });
  });

  it("n'autorise jamais un premier compte fermé sans code valide, quelle que soit l'entrée", () => {
    for (const installCodeCheck of ["invalid", "reserved"] as const) {
      const decision = decideSignupGate({ ...FIRST_CLOSED, installCodeCheck });

      expect(decision.allowed).toBe(false);
    }
  });
});

describe("domaines jetables (mailchecker)", () => {
  it("MailChecker.isValid refuse yopmail.com et accepte gmail.com", () => {
    expect(MailChecker.isValid("x@yopmail.com")).toBe(false);
    expect(MailChecker.isValid("x@gmail.com")).toBe(true);
  });

  it("isDisposableEmail suit MailChecker pour une forme x@domaine", () => {
    expect(isDisposableEmail("x@yopmail.com")).toBe(true);
    expect(isDisposableEmail("x@gmail.com")).toBe(false);
  });

  it("laisse une forme invalide à Better Auth", () => {
    expect(isDisposableEmail("pas-un-email")).toBe(false);
    expect(isDisposableEmail("")).toBe(false);
    expect(isDisposableEmail(undefined)).toBe(false);
  });
});
