import {
  INSTALL_CODE_LENGTH,
  formatInstallCode,
  normalizeInstallCode,
  SIGNUP_ERROR_CODE,
  type PublicSignupConfigDto,
} from "@kessel/shared";
import { AuthRequestError } from "@/shared/lib/auth";

// Aucun message du serveur n'est affiché : le texte vient de `code` (puis du statut), table de l'UI-SPEC.

export const GENERIC_AUTH_ERROR = "Une erreur est survenue. Réessayez.";
export const RATE_LIMITED_MESSAGE = "Trop de tentatives. Réessayez dans quelques minutes.";
export const EMAIL_NOT_VERIFIED_CODE = "EMAIL_NOT_VERIFIED";

const HTTP_TOO_MANY_REQUESTS = 429;

const AUTH_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  INVALID_EMAIL_OR_PASSWORD: "Email ou mot de passe incorrect.",
  [EMAIL_NOT_VERIFIED_CODE]:
    "Votre adresse email n'est pas encore confirmée. Ouvrez le lien reçu par email.",
  [SIGNUP_ERROR_CODE.SIGNUP_CLOSED]: "Les inscriptions sont fermées sur cette instance.",
  [SIGNUP_ERROR_CODE.INSTALL_CODE_INVALID]:
    "Code d'installation incorrect. Relisez-le dans les journaux du conteneur : il change à chaque redémarrage tant qu'aucun compte n'existe.",
  [SIGNUP_ERROR_CODE.CAPTCHA_INVALID]: "La vérification anti-robot a échoué. Réessayez.",
  [SIGNUP_ERROR_CODE.DISPOSABLE_EMAIL]:
    "Les adresses email jetables ne sont pas acceptées. Utilisez une autre adresse. Si la vôtre est légitime, contactez l'administrateur de l'instance.",
  [SIGNUP_ERROR_CODE.TERMS_REQUIRED]:
    "Acceptez les conditions d'utilisation et la politique de confidentialité pour créer un compte.",
  PASSWORD_TOO_SHORT: "Le mot de passe doit contenir au moins 8 caractères.",
  PASSWORD_TOO_LONG: "Le mot de passe ne peut pas dépasser 128 caractères.",
};

export function authErrorMessage(error: unknown): string {
  if (!(error instanceof AuthRequestError)) return GENERIC_AUTH_ERROR;
  const known = error.code !== null ? AUTH_ERROR_MESSAGES[error.code] : undefined;
  if (known !== undefined) return known;
  if (error.status === HTTP_TOO_MANY_REQUESTS) return RATE_LIMITED_MESSAGE;
  return GENERIC_AUTH_ERROR;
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

export const RESEND_SENT_MESSAGE =
  "Si ce compte attend sa confirmation, un nouvel email vient d'être envoyé.";

export type ResendOutcome = { kind: "sent" | "error"; message: string };

// Retour d'un renvoi d'email : identique que le compte existe ou non (anti-énumération). Seuls la limite
// de débit et l'échec réseau, qui ne disent rien du compte, sont signalés comme des erreurs.
export function resendOutcome(error: unknown): ResendOutcome {
  const isAccountBlind = error === null || (error instanceof AuthRequestError && error.status !== HTTP_TOO_MANY_REQUESTS);
  if (isAccountBlind) return { kind: "sent", message: RESEND_SENT_MESSAGE };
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

export const PASSWORD_MISMATCH_MESSAGE = "Les deux mots de passe ne correspondent pas.";
export const INVALID_TOKEN_CODE = "INVALID_TOKEN";

export function newPasswordErrorMessage(error: Exclude<NewPasswordError, null>): string {
  return error === "MISMATCH" ? PASSWORD_MISMATCH_MESSAGE : AUTH_ERROR_MESSAGES[error];
}

// Même URL sans le paramètre `token` : le jeton de réinitialisation ne doit pas rester dans la barre
// d'adresse ni dans l'historique du navigateur une fois lu.
export function urlWithoutToken(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("token");
  return url.toString();
}
