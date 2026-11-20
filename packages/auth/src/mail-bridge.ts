// Pont entre Better Auth (packages/auth) et le MAILER Nest (apps/api) : Better Auth ne connaît pas Nest.
// L'API enregistre ses handlers au démarrage ; tant qu'aucun n'est enregistré, l'envoi est un no-op qui
// ne journalise ni lien ni destinataire (D-03 : un lien de vérification ou de réinitialisation est un secret).

import { describeError } from "./describe-error";

export interface AuthMailHandlers {
  sendVerification(input: { to: string; url: string }): Promise<void>;
  sendReset(input: { to: string; url: string }): Promise<void>;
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
async function dispatch(
  method: keyof AuthMailHandlers,
  input: { to: string; url: string },
): Promise<void> {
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
