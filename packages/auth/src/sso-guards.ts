import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { SSO_PROVIDER_ID_PATTERN } from "@nolvi/shared";
import { authLocaleFromHeaders, authMessage, type AuthMessageCode } from "./auth-messages.i18n";

// Garde des requêtes SSO, avant le plugin `@better-auth/sso`. Deux refus, chacun avec sa raison.
//
// D7 : SAML reste fermé dans l'édition libre. Les routes SAML du plugin sont paramétrées (`/sso/saml2/...`), donc
// `disabledPaths` (correspondance exacte) ne les atteint pas : on refuse tout le préfixe, ainsi qu'une
// `samlConfig` à l'enregistrement ou à la mise à jour et un `providerType` saml à la connexion. L'édition
// payante rouvrira SAML par /ee (phase 02.3), pas ici.
//
// D5 : le fournisseur se choisit par son identifiant, jamais par email, domaine ou slug. Le plugin résout
// un domaine vers le premier fournisseur qui le liste : une organisation qui déclarerait le domaine d'une autre
// capterait ses connexions. La liste blanche refuse aussi `scopes` (le corps remplacerait ceux du fournisseur et
// pourrait demander `offline_access`), `additionalParams`, `loginHint`, `requestSignUp` et `newUserCallbackURL`,
// que la connexion de Nolvi n'envoie jamais.

const SAML_PATH_PREFIX = "/sso/saml2/";
const SSO_PATH_PREFIX = "/sso/";
const SIGN_IN_PATH = "/sign-in/sso";
const SAML_CONFIG_PATHS = new Set(["/sso/register", "/sso/update-provider"]);

/** Clés du corps de `/sign-in/sso` que Nolvi accepte ; toute autre clé renseignée est refusée. */
export const SSO_SIGN_IN_KEYS: ReadonlySet<string> = new Set(["providerId", "callbackURL", "errorCallbackURL"]);

export interface SsoRequestRefusal {
  status: "FORBIDDEN" | "BAD_REQUEST";
  message: AuthMessageCode;
}

const SAML_REFUSAL: SsoRequestRefusal = { status: "FORBIDDEN", message: "SAML_UNAVAILABLE" };
const PROVIDER_ID_REFUSAL: SsoRequestRefusal = { status: "BAD_REQUEST", message: "SSO_PROVIDER_ID_REQUIRED" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Un `/` final ne doit pas faire sortir une route du périmètre de la garde. */
function withoutTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

export function isSsoGuardedPath(path: string | undefined): boolean {
  const normalized = withoutTrailingSlash(path ?? "");
  return normalized === SIGN_IN_PATH || normalized.startsWith(SSO_PATH_PREFIX);
}

function decideSignIn(body: unknown): SsoRequestRefusal | null {
  if (!isRecord(body)) return PROVIDER_ID_REFUSAL;
  if (typeof body.providerType === "string" && body.providerType.toLowerCase() === "saml") return SAML_REFUSAL;
  if (typeof body.providerId !== "string" || !SSO_PROVIDER_ID_PATTERN.test(body.providerId)) return PROVIDER_ID_REFUSAL;
  const hasForbiddenKey = Object.entries(body).some(([key, value]) => value !== undefined && !SSO_SIGN_IN_KEYS.has(key));
  return hasForbiddenKey ? PROVIDER_ID_REFUSAL : null;
}

/** Décision pure : null laisse passer la requête, sinon le statut et le code du message du refus. */
export function decideSsoRequest(path: string, body: unknown): SsoRequestRefusal | null {
  const normalized = withoutTrailingSlash(path);
  if (normalized.startsWith(SAML_PATH_PREFIX)) return SAML_REFUSAL;
  if (SAML_CONFIG_PATHS.has(normalized) && isRecord(body) && body.samlConfig !== undefined) return SAML_REFUSAL;
  if (normalized === SIGN_IN_PATH) return decideSignIn(body);
  return null;
}

// Texte exact du refus de `/sign-in/sso` par @better-auth/sso 1.7.28 quand `domainVerified` n'est pas vrai (D9).
const UNVERIFIED_PROVIDER_MESSAGE = "Provider domain has not been verified";
const UNAUTHORIZED_STATUS = 401;

/** Vrai quand la réponse de `/sign-in/sso` est le refus du plugin pour un fournisseur aux domaines non prouvés. */
export function isUnverifiedProviderRefusal(returned: unknown): boolean {
  if (!(returned instanceof APIError) || returned.statusCode !== UNAUTHORIZED_STATUS) return false;
  const body = returned.body as { message?: unknown } | undefined;
  return body?.message === UNVERIFIED_PROVIDER_MESSAGE;
}

export const ssoGuards = {
  id: "nolvi-sso-guards",
  hooks: {
    // IN-01 : le plugin refuse un fournisseur non prouvé avant `resolveUser`, donc sans raison au journal. La raison
    // est écrite ici, comme les autres refus (D5) : ni email ni identifiant.
    after: [
      {
        matcher: (ctx) => withoutTrailingSlash(ctx.path ?? "") === SIGN_IN_PATH,
        handler: createAuthMiddleware(async (ctx) => {
          if (isUnverifiedProviderRefusal(ctx.context.returned)) {
            console.warn("Nolvi : connexion SSO refusée", "sso_domain_unverified");
          }
        }),
      },
    ],
    before: [
      {
        matcher: (ctx) => isSsoGuardedPath(ctx.path),
        handler: createAuthMiddleware(async (ctx) => {
          const refusal = decideSsoRequest(ctx.path ?? "", ctx.body);
          if (refusal === null) return;
          const locale = authLocaleFromHeaders(ctx.headers ?? ctx.request?.headers);
          throw new APIError(refusal.status, { message: authMessage(locale, refusal.message) });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
