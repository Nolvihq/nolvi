import {
  INSTALL_CODE_LENGTH,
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

export function loginTabs(_config: PublicSignupConfigDto | null | "error"): LoginTabsResult {
  return { tabs: [], defaultTab: "login", configUnavailable: false };
}

export function installCodeInputValue(_raw: string): string {
  return "";
}
