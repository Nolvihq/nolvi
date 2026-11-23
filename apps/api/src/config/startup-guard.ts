import { isConfiguredValue, resolveInstanceConfig } from "@kessel/shared";

// Garde de démarrage D-03 : le mode ouvert envoie des emails de vérification, il exige donc un SMTP.
// Appelée par main.ts avant NestFactory.create. Elle n'est pas une règle Joi : bootTestApp compile l'AppModule
// en mode ouvert sans SMTP (plan 02), une règle Joi ferait échouer toutes les specs. Fonction pure, relue
// sur l'env passé en paramètre avec la même définition de « configuré » que le reste de l'instance.

export class StartupConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StartupConfigError";
  }
}

const OPEN_WITHOUT_SMTP =
  "SIGNUP_MODE=open exige un serveur SMTP : renseignez SMTP_HOST ou passez SIGNUP_MODE=closed.";

// Sans BETTER_AUTH_URL, Better Auth bâtit les liens des emails (vérification, réinitialisation) depuis
// l'en-tête Host de la requête : un tiers pourrait y glisser son domaine (injection d'hôte). Exigé en
// production seulement ; les specs (NODE_ENV=test) et le dev local gardent l'URL implicite.
const PRODUCTION_WITHOUT_AUTH_URL =
  "BETTER_AUTH_URL est requis en production : renseignez l'URL publique de l'instance (https://...).";

const INVALID_AUTH_URL =
  "BETTER_AUTH_URL est invalide : renseignez une URL absolue http(s)://... (ex. https://kessel.example.fr).";

// Une valeur renseignée mais illisible ("kessel.example.fr" sans schéma) casserait les liens des emails.
function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function assertStartupConfig(env: Record<string, string | undefined>): void {
  const { signupMode, smtpConfigured } = resolveInstanceConfig(env);
  if (signupMode === "open" && !smtpConfigured) {
    throw new StartupConfigError(OPEN_WITHOUT_SMTP);
  }
  if (env.NODE_ENV === "production" && (env.BETTER_AUTH_URL ?? "").trim() === "") {
    throw new StartupConfigError(PRODUCTION_WITHOUT_AUTH_URL);
  }
  const authUrl = (env.BETTER_AUTH_URL ?? "").trim();
  if (authUrl !== "" && !isAbsoluteHttpUrl(authUrl)) {
    throw new StartupConfigError(INVALID_AUTH_URL);
  }
}

const SMTP_WITHOUT_AUTH_MAILER =
  "SMTP est configuré mais les emails d'authentification ne sont pas branchés : MailModule n'a pas enregistré son pont.";

// Appelée par main.ts après l'initialisation des modules (onModuleInit enregistre le pont). Sans pont, les
// liens de vérification et de réinitialisation ne partiraient jamais, sans erreur visible.
export function assertAuthMailerRegistered(env: Record<string, string | undefined>, registered: boolean): void {
  if (resolveInstanceConfig(env).smtpConfigured && !registered) {
    throw new StartupConfigError(SMTP_WITHOUT_AUTH_MAILER);
  }
}

const KEY_WITHOUT_AI_PROVIDER =
  "ANTHROPIC_API_KEY est renseignée mais AI_PROVIDER est vide : l'IA est désactivée. Ajoutez AI_PROVIDER=anthropic et le modèle pour la réactiver (voir UPGRADE.md).";

// Avertissements non bloquants du démarrage (D-12) : une instance qui n'avait que la clé Anthropic démarre,
// IA désactivée, au lieu de choisir un fournisseur et un modèle à la place de l'opérateur. Pure ; main.ts
// journalise chaque message. Aucune valeur d'env n'y figure.
export function aiStartupWarnings(env: Record<string, string | undefined>): string[] {
  const providerIsEmpty = (env.AI_PROVIDER ?? "").trim() === "";
  return providerIsEmpty && isConfiguredValue(env.ANTHROPIC_API_KEY) ? [KEY_WITHOUT_AI_PROVIDER] : [];
}
