import { APIError, createAuthMiddleware } from "better-auth/api";
import MailChecker from "mailchecker";
import {
  SIGNUP_ERROR_CODE,
  resolveInstanceConfig,
  type SignupErrorCode,
  type SignupMode,
} from "@kessel/shared";
import { authLocaleFromHeaders, authMessage, type AuthLocale } from "./auth-messages.i18n";
import { releaseInstallCodeReservation, verifyAndReserveInstallCode, type InstallCodeCheck } from "./install-code";

// Porte d'inscription (ONB-03, ONB-04, RGPD-03). La décision est une fonction pure ; le hook Better Auth
// ne fait que rassembler les entrées (env relu à chaque requête, nombre de comptes, code, captcha).

const SIGNUP_PATH = "/sign-up/email";
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;
// Forme `x@domaine.tld` : en dessous, l'adresse est invalide et c'est Better Auth qui la refuse.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type CaptchaCheck = "off" | "valid" | "invalid";

export interface SignupGateInput {
  mode: SignupMode;
  userCount: number;
  installCode: unknown;
  installCodeCheck: InstallCodeCheck;
  captcha: CaptchaCheck;
  emailDisposable: boolean;
  acceptTerms: unknown;
  passwordLength: number;
  /** Langue du texte de refus ; absente, français. Le code et le statut ne dépendent pas d'elle. */
  locale?: AuthLocale;
}

export type SignupGateCode = SignupErrorCode | "PASSWORD_TOO_SHORT" | "PASSWORD_TOO_LONG";

export type SignupGateDecision =
  | { allowed: true }
  | { allowed: false; status: "FORBIDDEN" | "BAD_REQUEST"; code: SignupGateCode; message: string };

function deny(
  status: "FORBIDDEN" | "BAD_REQUEST",
  code: SignupGateCode,
  locale: AuthLocale,
  values?: Record<string, number>,
): SignupGateDecision {
  return { allowed: false, status, code, message: authMessage(locale, code, values) };
}

/** Ordre : mode et premier compte, code, domaine jetable, acceptation, captcha (le plus coûteux en dernier). Jamais de premier compte sans code valide. */
export function decideSignupGate(input: SignupGateInput): SignupGateDecision {
  const locale = input.locale ?? "fr";
  if (input.mode === "closed") {
    if (input.userCount > 0) {
      return deny("FORBIDDEN", SIGNUP_ERROR_CODE.SIGNUP_CLOSED, locale);
    }
    // Longueur contrôlée avant le code : une faute de saisie ne doit pas réserver le code.
    if (input.passwordLength < PASSWORD_MIN_LENGTH) {
      return deny("BAD_REQUEST", "PASSWORD_TOO_SHORT", locale, { min: PASSWORD_MIN_LENGTH });
    }
    if (input.passwordLength > PASSWORD_MAX_LENGTH) {
      return deny("BAD_REQUEST", "PASSWORD_TOO_LONG", locale, { max: PASSWORD_MAX_LENGTH });
    }
    if (input.installCodeCheck !== "valid") {
      return deny("FORBIDDEN", SIGNUP_ERROR_CODE.INSTALL_CODE_INVALID, locale);
    }
  }
  if (input.emailDisposable) {
    return deny("BAD_REQUEST", SIGNUP_ERROR_CODE.DISPOSABLE_EMAIL, locale);
  }
  if (input.acceptTerms !== true) {
    return deny("BAD_REQUEST", SIGNUP_ERROR_CODE.TERMS_REQUIRED, locale);
  }
  if (input.captcha === "invalid") {
    return deny("FORBIDDEN", SIGNUP_ERROR_CODE.CAPTCHA_INVALID, locale);
  }
  return { allowed: true };
}

/** Domaine jetable d'après la liste mailchecker ; une forme invalide n'est pas jugée ici. */
export function isDisposableEmail(email: unknown): boolean {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  return EMAIL_SHAPE.test(trimmed) && !MailChecker.isValid(trimmed);
}

export interface SignupGateDeps {
  countUsers(): Promise<number>;
  verifyCaptcha(body: Record<string, unknown>): Promise<CaptchaCheck>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** Hook `before` de Better Auth : actif seulement sur `/sign-up/email`. */
export function createSignupGateHook(deps: SignupGateDeps) {
  return createAuthMiddleware(async (ctx) => {
    if (ctx.path !== SIGNUP_PATH) return;

    const body = asRecord(ctx.body);
    const config = resolveInstanceConfig(process.env);
    const userCount = await deps.countUsers();
    const passwordLength = typeof body.password === "string" ? body.password.length : 0;
    const lengthOk = passwordLength >= PASSWORD_MIN_LENGTH && passwordLength <= PASSWORD_MAX_LENGTH;
    const isFirstClosedAccount = config.signupMode === "closed" && userCount === 0;

    // La réservation n'a lieu qu'ici, après le contrôle de longueur, et seulement pour le premier compte fermé.
    const reservation = Symbol("signup-install-code");
    const installCodeCheck: InstallCodeCheck =
      isFirstClosedAccount && lengthOk ? verifyAndReserveInstallCode(body.installCode, new Date(), reservation) : "invalid";

    // Tout échec après réservation (refus de la porte, captcha ou base qui lèvent) libère SA réservation :
    // le code reste utilisable. Si la porte laisse passer, la réservation tient jusqu'à la création du compte.
    try {
      const input: SignupGateInput = {
        mode: config.signupMode,
        userCount,
        installCode: body.installCode,
        installCodeCheck,
        captcha: "off",
        emailDisposable: isDisposableEmail(body.email),
        acceptTerms: body.acceptTerms,
        passwordLength,
        locale: authLocaleFromHeaders(ctx.headers ?? ctx.request?.headers),
      };
      // Le captcha (PBKDF2) ne se vérifie que pour une requête que les contrôles bon marché laissent passer.
      let decision = decideSignupGate(input);
      if (decision.allowed) decision = decideSignupGate({ ...input, captcha: await deps.verifyCaptcha(body) });
      if (!decision.allowed) {
        throw new APIError(decision.status, { message: decision.message, code: decision.code });
      }
    } catch (err) {
      if (installCodeCheck === "valid") releaseInstallCodeReservation(reservation);
      throw err;
    }
  });
}
