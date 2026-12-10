// Textes des refus produits par les middlewares Better Auth de Nolvi (I18N-01, D-23). Ces middlewares
// tournent hors Nest : le filtre d'exceptions de l'API ne voit jamais leurs erreurs, donc le package choisit
// lui-même le texte d'après les en-têtes de la requête. Les codes et les statuts ne changent pas : le web
// les rattache à ses propres textes (06-18), ces messages servent aux clients d'API et aux codes non mappés.
// Convention 06-15 A-B11 : table `Record<"fr" | "en", ...>`, TypeScript impose la parité.

export type AuthLocale = "fr" | "en";

export type AuthMessageCode =
  | "SIGNUP_CLOSED"
  | "INSTALL_CODE_INVALID"
  | "DISPOSABLE_EMAIL"
  | "TERMS_REQUIRED"
  | "CAPTCHA_INVALID"
  | "PASSWORD_TOO_SHORT"
  | "PASSWORD_TOO_LONG"
  | "INVITATIONS_UNAVAILABLE"
  | "ORG_UPDATE_UNAVAILABLE"
  | "OAUTH_REDIRECT_URI_REFUSED"
  | "OAUTH_SCOPES_ALLOWED"
  | "OAUTH_METADATA_REFUSED"
  | "SAML_UNAVAILABLE"
  | "SSO_PROVIDER_ID_REQUIRED";

/** Interpolation en accolades simples `{nom}`, comme les catalogues de l'API. */
export const AUTH_MESSAGES: Record<AuthLocale, Record<AuthMessageCode, string>> = {
  fr: {
    SIGNUP_CLOSED: "Les inscriptions sont fermées sur cette instance.",
    INSTALL_CODE_INVALID: "Code d'installation invalide.",
    DISPOSABLE_EMAIL: "Les adresses email jetables ne sont pas acceptées.",
    TERMS_REQUIRED: "Vous devez accepter les conditions d'utilisation et la politique de confidentialité.",
    CAPTCHA_INVALID: "Vérification anti-robot invalide.",
    PASSWORD_TOO_SHORT: "Le mot de passe doit faire au moins {min} caractères.",
    PASSWORD_TOO_LONG: "Le mot de passe ne doit pas dépasser {max} caractères.",
    INVITATIONS_UNAVAILABLE: "Les invitations ne sont pas disponibles : un compte n'appartient qu'à une organisation.",
    ORG_UPDATE_UNAVAILABLE: "La mise à jour de l'organisation passe par les réglages de l'organisation.",
    OAUTH_REDIRECT_URI_REFUSED: "redirect_uri non autorisée pour l'enregistrement dynamique",
    OAUTH_SCOPES_ALLOWED: "portées autorisées : {scopes}",
    OAUTH_METADATA_REFUSED: "métadonnée non prise en charge pour l'enregistrement dynamique : {field}",
    SAML_UNAVAILABLE: "La connexion SAML n'est pas disponible dans cette édition.",
    SSO_PROVIDER_ID_REQUIRED: "Indiquez l'identifiant SSO de votre organisation.",
  },
  en: {
    SIGNUP_CLOSED: "Sign-ups are closed on this instance.",
    INSTALL_CODE_INVALID: "Invalid install code.",
    DISPOSABLE_EMAIL: "Disposable email addresses are not accepted.",
    TERMS_REQUIRED: "You must accept the terms of use and the privacy policy.",
    CAPTCHA_INVALID: "Invalid anti-bot check.",
    PASSWORD_TOO_SHORT: "The password must be at least {min} characters long.",
    PASSWORD_TOO_LONG: "The password must not exceed {max} characters.",
    INVITATIONS_UNAVAILABLE: "Invitations are not available: an account belongs to a single organisation.",
    ORG_UPDATE_UNAVAILABLE: "Organisation updates go through the organisation settings.",
    OAUTH_REDIRECT_URI_REFUSED: "redirect_uri not allowed for dynamic registration",
    OAUTH_SCOPES_ALLOWED: "allowed scopes: {scopes}",
    OAUTH_METADATA_REFUSED: "metadata not supported for dynamic registration: {field}",
    SAML_UNAVAILABLE: "SAML sign-in is not available in this edition.",
    SSO_PROVIDER_ID_REQUIRED: "Enter your organization's SSO ID.",
  },
};

const LANGUAGE_COOKIES = ["nolvi_lang", "portal_lang"] as const;
const ENGLISH_TAG = /^en(-|$)/i;

function cookieFromHeader(header: string, name: string): string | undefined {
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    if (value) return value;
  }
  return undefined;
}

/**
 * Langue d'une requête : cookie `nolvi_lang` (ou `portal_lang`), puis première balise de `Accept-Language`,
 * puis français. Normalisée en fr ou en : l'en-tête ne sert qu'à choisir une entrée du dictionnaire (T-06-141).
 * Même règle que `localeFromRequest` de l'API, que ce package ne peut pas importer.
 */
export function authLocaleFromHeaders(headers: Headers | undefined): AuthLocale {
  if (!headers) return "fr";
  const cookies = headers.get("cookie");
  if (cookies) {
    for (const name of LANGUAGE_COOKIES) {
      const value = cookieFromHeader(cookies, name);
      if (value) return ENGLISH_TAG.test(value) ? "en" : "fr";
    }
  }
  const firstTag = headers.get("accept-language")?.split(",")[0]?.split(";")[0]?.trim();
  return firstTag && ENGLISH_TAG.test(firstTag) ? "en" : "fr";
}

/** Texte d'un refus dans la langue demandée ; `values` remplace les `{nom}`. */
export function authMessage(locale: AuthLocale, code: AuthMessageCode, values: Record<string, string | number> = {}): string {
  return AUTH_MESSAGES[locale][code].replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}
