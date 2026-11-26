import MailChecker from "mailchecker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { armInstallCode, consumeInstallCode, verifyAndReserveInstallCode } from "./install-code";
import { createSignupGateHook, decideSignupGate, isDisposableEmail, type CaptchaCheck, type SignupGateInput } from "./signup-gate";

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

  it("domaine jetable et acceptation manquante l'emportent sur un captcha invalide (contrôles bon marché d'abord)", () => {
    expect(decideSignupGate({ ...ALLOWED_OPEN, captcha: "invalid", emailDisposable: true })).toMatchObject({
      allowed: false,
      code: "DISPOSABLE_EMAIL",
    });
    expect(decideSignupGate({ ...ALLOWED_OPEN, captcha: "invalid", acceptTerms: false })).toMatchObject({
      allowed: false,
      code: "TERMS_REQUIRED",
    });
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

describe("createSignupGateHook : le captcha passe après les contrôles bon marché", () => {
  const ENV_KEYS = ["SIGNUP_MODE"] as const;
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const VALID_BODY = { email: "a@example.com", password: "motdepasse-ok", acceptTerms: true };

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const run = async (
    body: Record<string, unknown>,
    userCount: number,
    verifyCaptcha = vi.fn(async (): Promise<CaptchaCheck> => "valid"),
  ) => {
    const hook = createSignupGateHook({ countUsers: async () => userCount, verifyCaptcha });
    const outcome = await hook({ path: "/sign-up/email", body, context: {} } as never).then(
      () => "allowed",
      (err: { body?: { code?: string } }) => err.body?.code ?? "error",
    );
    return { outcome, verifyCaptcha };
  };

  it.each([
    ["mode fermé avec des comptes", "closed", VALID_BODY, 2, "SIGNUP_CLOSED"],
    ["domaine jetable", "open", { ...VALID_BODY, email: "a@mailinator.com" }, 2, "DISPOSABLE_EMAIL"],
    ["acceptation manquante", "open", { ...VALID_BODY, acceptTerms: false }, 2, "TERMS_REQUIRED"],
  ])("ne calcule pas le captcha pour une requête refusée : %s", async (_label, mode, body, userCount, code) => {
    process.env.SIGNUP_MODE = mode;

    const { outcome, verifyCaptcha } = await run(body, userCount);

    expect(outcome).toBe(code);
    expect(verifyCaptcha).not.toHaveBeenCalled();
  });

  it("vérifie le captcha une fois les contrôles bon marché passés, et un captcha invalide refuse", async () => {
    process.env.SIGNUP_MODE = "open";

    const valid = await run(VALID_BODY, 2);
    const invalid = await run(VALID_BODY, 2, vi.fn(async (): Promise<CaptchaCheck> => "invalid"));

    expect(valid.outcome).toBe("allowed");
    expect(valid.verifyCaptcha).toHaveBeenCalledTimes(1);
    expect(invalid.outcome).toBe("CAPTCHA_INVALID");
    expect(invalid.verifyCaptcha).toHaveBeenCalledTimes(1);
  });
});

describe("createSignupGateHook : langue du refus (I18N-01)", () => {
  const BODY = { email: "a@mailinator.com", password: "motdepasse-ok", acceptTerms: true };

  const refusal = async (headers?: Record<string, string>) => {
    const hook = createSignupGateHook({ countUsers: async () => 2, verifyCaptcha: async () => "valid" });
    const ctx = { path: "/sign-up/email", body: BODY, headers: headers ? new Headers(headers) : undefined, context: {} };
    return hook(ctx as never).then(
      () => null,
      (err: { status?: string; body?: { code?: string; message?: string } }) => ({ status: err.status, ...err.body }),
    );
  };

  it("refuse en anglais avec Accept-Language: en, même code et même statut", async () => {
    process.env.SIGNUP_MODE = "open";

    const english = await refusal({ "accept-language": "en-GB,en;q=0.9" });
    const french = await refusal();

    expect(english).toMatchObject({ status: "BAD_REQUEST", code: "DISPOSABLE_EMAIL", message: "Disposable email addresses are not accepted." });
    expect(french).toMatchObject({ status: "BAD_REQUEST", code: "DISPOSABLE_EMAIL", message: "Les adresses email jetables ne sont pas acceptées." });
  });

  it("le cookie kessel_lang l'emporte sur Accept-Language", async () => {
    process.env.SIGNUP_MODE = "open";

    const refused = await refusal({ cookie: "kessel_lang=en", "accept-language": "fr-FR" });

    expect(refused?.message).toBe("Disposable email addresses are not accepted.");
  });

  it("une langue inconnue retombe en français", async () => {
    process.env.SIGNUP_MODE = "open";

    const refused = await refusal({ "accept-language": "de-DE" });

    expect(refused?.message).toBe("Les adresses email jetables ne sont pas acceptées.");
  });

  it("interpole les bornes du mot de passe en anglais", () => {
    const decision = decideSignupGate({ ...FIRST_CLOSED, passwordLength: 7, locale: "en" });

    expect(decision).toMatchObject({ code: "PASSWORD_TOO_SHORT", message: "The password must be at least 8 characters long." });
  });
});

describe("createSignupGateHook : libération de la réservation", () => {
  const ENV_KEYS = ["SIGNUP_MODE"] as const;
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    consumeInstallCode();
  });

  it("libère la réservation du code quand la vérification captcha lève", async () => {
    process.env.SIGNUP_MODE = "closed";
    let line = "";
    armInstallCode((l) => {
      line = l;
    });
    const code = /Code d'installation : ([A-Z0-9]{4}-[A-Z0-9]{4})\./.exec(line)?.[1] ?? "";
    const hook = createSignupGateHook({
      countUsers: async () => 0,
      verifyCaptcha: async () => {
        throw new Error("captcha indisponible");
      },
    });
    const body = { email: "a@example.com", password: "motdepasse-ok", acceptTerms: true, installCode: code };

    await expect(hook({ path: "/sign-up/email", body, context: {} } as never)).rejects.toThrow("captcha indisponible");

    expect(verifyAndReserveInstallCode(code)).toBe("valid");
  });
});
