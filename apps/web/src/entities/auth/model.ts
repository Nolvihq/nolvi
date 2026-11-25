import {
  INSTALL_CODE_LENGTH,
  formatInstallCode,
  normalizeInstallCode,
  SIGNUP_ERROR_CODE,
  type PublicSignupConfigDto,
} from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { AuthRequestError } from "@/shared/lib/auth";

// Aucun message du serveur n'est affiché : le texte vient de `code` (puis du statut), table de l'UI-SPEC.

export const EMAIL_NOT_VERIFIED_CODE = "EMAIL_NOT_VERIFIED";

const HTTP_TOO_MANY_REQUESTS = 429;

// Codes dont le texte vient du catalogue `auth:errors.<code>` (résolu à l'appel : il suit la langue active).
const KNOWN_AUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  "INVALID_EMAIL_OR_PASSWORD",
  EMAIL_NOT_VERIFIED_CODE,
  SIGNUP_ERROR_CODE.SIGNUP_CLOSED,
  SIGNUP_ERROR_CODE.INSTALL_CODE_INVALID,
  SIGNUP_ERROR_CODE.CAPTCHA_INVALID,
  SIGNUP_ERROR_CODE.DISPOSABLE_EMAIL,
  SIGNUP_ERROR_CODE.TERMS_REQUIRED,
  "PASSWORD_TOO_SHORT",
  "PASSWORD_TOO_LONG",
]);

export function authErrorMessage(error: unknown): string {
  if (!(error instanceof AuthRequestError)) return i18n.t("auth:errors.generic");
  if (error.code !== null && KNOWN_AUTH_ERROR_CODES.has(error.code)) {
    return i18n.t(`auth:errors.${error.code}`);
  }
  if (error.status === HTTP_TOO_MANY_REQUESTS) return i18n.t("auth:errors.rate_limited");
  return i18n.t("auth:errors.generic");
}

export interface SignupState {
  acceptTerms: boolean;
  firstAccount: boolean;
  installCode: string;
}

export function canSubmitSignup(state: SignupState): boolean {
  if (!state.acceptTerms) return false;
  if (!state.firstAccount) return true;
  return normalizeInstallCode(state.installCode).length >= INSTALL_CODE_LENGTH;
}

export type ResendOutcome = { kind: "sent" | "error"; message: string };

// Retour d'un renvoi d'email : identique que le compte existe ou non (anti-énumération). Seuls la limite
// de débit et l'échec réseau, qui ne disent rien du compte, sont signalés comme des erreurs.
export function resendOutcome(error: unknown): ResendOutcome {
  const isAccountBlind = error === null || (error instanceof AuthRequestError && error.status !== HTTP_TOO_MANY_REQUESTS);
  if (isAccountBlind) return { kind: "sent", message: i18n.t("auth:resend.sent") };
  return { kind: "error", message: authErrorMessage(error) };
}

export type LoginTab = "login" | "signup" | "first-account";

export interface LoginTabsResult {
  tabs: LoginTab[];
  defaultTab: LoginTab;
  configUnavailable: boolean;
}

// null = config en cours de chargement : pas d'onglets, le formulaire de connexion reste utilisable.
// "error" = config indisponible : connexion seule et drapeau pour la ligne d'aide.
export function loginTabs(config: PublicSignupConfigDto | null | "error"): LoginTabsResult {
  if (config === null) return { tabs: [], defaultTab: "login", configUnavailable: false };
  if (config === "error") return { tabs: ["login"], defaultTab: "login", configUnavailable: true };
  if (config.firstAccount) {
    return { tabs: ["first-account"], defaultTab: "first-account", configUnavailable: false };
  }
  const tabs: LoginTab[] = config.signupOpen ? ["login", "signup"] : ["login"];
  return { tabs, defaultTab: "login", configUnavailable: false };
}

const INSTALL_CODE_GROUP_LENGTH = 4;

// Valeur affichée dans le champ : majuscules, séparateurs ignorés, tiret seulement une fois le premier
// groupe dépassé (sinon l'effacement du tiret serait aussitôt annulé).
export function installCodeInputValue(raw: string): string {
  const code = normalizeInstallCode(raw).slice(0, INSTALL_CODE_LENGTH);
  return code.length > INSTALL_CODE_GROUP_LENGTH ? formatInstallCode(code) : code;
}

export type AuthField = "email" | "password" | "install-code";

const ERROR_FIELD: Readonly<Record<string, AuthField>> = {
  INVALID_EMAIL_OR_PASSWORD: "password",
  [SIGNUP_ERROR_CODE.DISPOSABLE_EMAIL]: "email",
  PASSWORD_TOO_SHORT: "password",
  PASSWORD_TOO_LONG: "password",
  [SIGNUP_ERROR_CODE.INSTALL_CODE_INVALID]: "install-code",
};

// Champ à focaliser (et à marquer en erreur) pour un échec d'auth ; null quand l'erreur concerne le formulaire.
export function authErrorField(error: unknown): AuthField | null {
  if (!(error instanceof AuthRequestError) || error.code === null) return null;
  return ERROR_FIELD[error.code] ?? null;
}

export type NewPasswordError = "PASSWORD_TOO_SHORT" | "PASSWORD_TOO_LONG" | "MISMATCH" | null;

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

// Règles du nouveau mot de passe (mêmes bornes que l'inscription) puis égalité avec la confirmation.
// La longueur est testée avant l'écart : une saisie trop courte est signalée même si la confirmation diffère.
export function validateNewPassword(password: string, confirm: string): NewPasswordError {
  if (password.length < PASSWORD_MIN_LENGTH) return "PASSWORD_TOO_SHORT";
  if (password.length > PASSWORD_MAX_LENGTH) return "PASSWORD_TOO_LONG";
  if (password !== confirm) return "MISMATCH";
  return null;
}

export const INVALID_TOKEN_CODE = "INVALID_TOKEN";

export function newPasswordErrorMessage(error: Exclude<NewPasswordError, null>): string {
  if (error === "MISMATCH") return i18n.t("auth:errors.password_mismatch");
  return error === "PASSWORD_TOO_SHORT"
    ? i18n.t("auth:errors.PASSWORD_TOO_SHORT")
    : i18n.t("auth:errors.PASSWORD_TOO_LONG");
}

// Même URL sans le paramètre `token` : le jeton de réinitialisation ne doit pas rester dans la barre
// d'adresse ni dans l'historique du navigateur une fois lu.
export function urlWithoutToken(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("token");
  return url.toString();
}
