// Pont entre Better Auth (packages/auth) et le MAILER Nest (apps/api) : Better Auth ne connaît pas Nest.
// L'API enregistre ses handlers au démarrage ; tant qu'aucun n'est enregistré, l'envoi est un no-op qui
// ne journalise ni lien ni destinataire (D-03 : un lien de vérification ou de réinitialisation est un secret).

import { describeError } from "./describe-error";

/** Langue d'un email d'authentification : aucune organisation ni préférence de compte n'existe à ce stade. */
export type AuthMailLocale = "fr" | "en";

export interface AuthMailInput {
  to: string;
  url: string;
  /** Langue de la requête qui a déclenché l'envoi (I18N-01) ; absente, l'email part en français. */
  locale?: AuthMailLocale;
}

export interface AuthMailHandlers {
  sendVerification(input: AuthMailInput): Promise<void>;
  sendReset(input: AuthMailInput): Promise<void>;
}

const LANGUAGE_COOKIES = ["kessel_lang", "portal_lang"] as const;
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
 * Langue de la requête Better Auth : cookie `kessel_lang` (ou `portal_lang`), puis première balise de
 * `Accept-Language`, puis français. Normalisée en fr ou en : aucune valeur d'en-tête ne sert de clé ni de chemin
 * (T-06-140). Même règle que `localeFromRequest` de l'API, que ce package ne peut pas importer.
 */
export function authMailLocaleFromRequest(request: Request | undefined): AuthMailLocale {
  if (!request) return "fr";
  const cookies = request.headers.get("cookie");
  if (cookies) {
    for (const name of LANGUAGE_COOKIES) {
      const value = cookieFromHeader(cookies, name);
      if (value) return ENGLISH_TAG.test(value) ? "en" : "fr";
    }
  }
  const firstTag = request.headers.get("accept-language")?.split(",")[0]?.split(";")[0]?.trim();
  return firstTag && ENGLISH_TAG.test(firstTag) ? "en" : "fr";
}

const BRIDGE_MISSING_WARNING = "Pont mailer non enregistré : email d'authentification non envoyé.";
const SEND_FAILED_WARNING = "Échec de l'envoi d'un email d'authentification.";

let registered: AuthMailHandlers | null = null;

/** Vrai une fois les handlers de l'API enregistrés (contrôlé au démarrage quand SMTP est configuré). */
export function isAuthMailerRegistered(): boolean {
  return registered !== null;
}

/** Remplace les handlers enregistrés (le dernier appel l'emporte). */
export function setAuthMailer(handlers: AuthMailHandlers): void {
  registered = handlers;
}

// Better Auth appelle ces méthodes sans les attendre (un `await` rendrait le temps de réponse du signup
// dépendant de l'existence du compte) : elles ne rejettent jamais, et n'écrivent aucune donnée de l'email.
async function dispatch(method: keyof AuthMailHandlers, input: AuthMailInput): Promise<void> {
  if (!registered) {
    console.warn(BRIDGE_MISSING_WARNING);
    return;
  }
  try {
    await registered[method](input);
  } catch (err) {
    console.warn(SEND_FAILED_WARNING, describeError(err));
  }
}

export const authMailer: AuthMailHandlers = {
  sendVerification: (input) => dispatch("sendVerification", input),
  sendReset: (input) => dispatch("sendReset", input),
};
