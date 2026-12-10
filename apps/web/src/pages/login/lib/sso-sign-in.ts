// Aides pures de l'entrée SSO de la page de connexion (SSO-02, D5), à côté de oauth-flow.ts :
// un module de page, une entité ne doit pas les importer.

import { hasOAuthQuery, resumeOAuthUrl } from "./oauth-flow";

// Valeur lue par la page de connexion au retour d'un refus. Seule sa présence compte, jamais le code d'erreur
// que Better Auth y ajoute (`&error=...`) : la page ne dit pas pourquoi la connexion SSO a échoué.
const SSO_FAILED_PARAM = "sso";
const SSO_FAILED_VALUE = "failed";
const SSO_FAILED_PATH = "/login?sso=failed";

export interface SsoSignInTargets {
  callbackURL: string;
  errorCallbackURL: string;
}

/**
 * Adresses de retour envoyées au démarrage de la connexion SSO. Pendant une autorisation d'assistant IA,
 * la connexion reprend l'autorisation (URL locale construite par oauth-flow) ; sinon elle arrive sur /.
 * Le serveur valide de toute façon ces adresses contre les origines de confiance.
 */
export function ssoSignInTargets(search: string): SsoSignInTargets {
  const resumeUrl = hasOAuthQuery(search) ? resumeOAuthUrl(search) : null;
  return { callbackURL: resumeUrl ?? "/", errorCallbackURL: SSO_FAILED_PATH };
}

/** Identifiant SSO tapé : espaces retirés et minuscules, le format se vérifie à l'envoi sans message. */
export function normalizeSsoIdInput(value: string): string {
  return value.trim().toLowerCase();
}

/** Vrai quand /login est ouverte après un refus de connexion SSO. */
export function isSsoFailedReturn(search: string): boolean {
  return new URLSearchParams(search).get(SSO_FAILED_PARAM) === SSO_FAILED_VALUE;
}
