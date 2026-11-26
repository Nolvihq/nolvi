import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { MCP_SCOPES } from "@kessel/shared";
import { authLocaleFromHeaders, authMessage, type AuthLocale } from "./auth-messages.i18n";

// Borne l'enregistrement dynamique anonyme (MCP-04, T-05-19, Pitfall 9). Claude et ChatGPT s'enregistrent sans
// compte : sans cette garde, n'importe qui créerait un client pointant vers une redirect_uri quelconque et
// hameçonnerait un consentement. La liste est un choix de Kessel (better-auth ne l'exige pas).
//
// Comparaison par URL ANALYSÉE (schéma, hôte exact, port, chemin) : aucune correspondance par sous-chaîne,
// `https://claude.ai.evil.test/...` et `http://claude.ai/...` sont refusés.

const EXACT_REDIRECTS = new Set([
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
]);
const CHATGPT_HOST = "chatgpt.com";
const CHATGPT_PATH_PREFIX = "/connector/oauth/";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

const REGISTER_PATH = "/oauth2/register";
const ALLOWED_SCOPES: ReadonlySet<string> = new Set(MCP_SCOPES);

export interface RegistrationRefusal {
  error: "invalid_redirect_uri" | "invalid_client_metadata";
  description: string;
}

/** Redirections supplémentaires de l'opérateur (MCP_OAUTH_REDIRECT_URIS : URI exactes séparées par des virgules). */
export function extraRedirectUris(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.MCP_OAUTH_REDIRECT_URIS ?? "")
    .split(",")
    .map((uri) => uri.trim())
    .filter((uri) => uri !== "");
}

function parseUrl(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

export function isAllowedRedirectUri(uri: string, extra: string[]): boolean {
  if (extra.includes(uri)) return true;
  const url = parseUrl(uri);
  if (!url || url.username !== "" || url.password !== "" || url.hash !== "") return false;

  // Callbacks exacts de Claude et de ChatGPT : https, sans port ni paramètres.
  if (url.protocol === "https:" && url.port === "" && url.search === "" && EXACT_REDIRECTS.has(`${url.origin}${url.pathname}`)) {
    return true;
  }
  // ChatGPT : callbacks générés sous /connector/oauth/<identifiant> (le chemin analysé a déjà résolu les « .. »).
  if (
    url.protocol === "https:" &&
    url.hostname === CHATGPT_HOST &&
    url.port === "" &&
    url.pathname.startsWith(CHATGPT_PATH_PREFIX) &&
    url.pathname.length > CHATGPT_PATH_PREFIX.length
  ) {
    return true;
  }
  // Clients locaux (Claude Code, MCP Inspector) : boucle locale en http, n'importe quel port.
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/** Vérifie le corps d'un enregistrement ; null = conforme (la forme du corps reste validée par le plugin). */
export function validateRegistrationBody(body: unknown, extra: string[], locale: AuthLocale = "fr"): RegistrationRefusal | null {
  if (body === null || typeof body !== "object") return null;
  const { redirect_uris: redirectUris, scope } = body as { redirect_uris?: unknown; scope?: unknown };

  if (Array.isArray(redirectUris)) {
    const refused = redirectUris.some((uri) => typeof uri !== "string" || !isAllowedRedirectUri(uri, extra));
    if (refused) {
      return { error: "invalid_redirect_uri", description: authMessage(locale, "OAUTH_REDIRECT_URI_REFUSED") };
    }
  }
  if (typeof scope === "string") {
    const unknownScope = scope.split(" ").some((item) => item !== "" && !ALLOWED_SCOPES.has(item));
    if (unknownScope) {
      return { error: "invalid_client_metadata", description: authMessage(locale, "OAUTH_SCOPES_ALLOWED", { scopes: MCP_SCOPES.join(", ") }) };
    }
  }
  return null;
}

export const guardOAuthRegistration = {
  id: "kessel-guard-oauth-registration",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === REGISTER_PATH,
        handler: createAuthMiddleware(async (ctx) => {
          // Liste relue à chaque requête : la variable d'env peut être posée après l'import.
          const locale = authLocaleFromHeaders(ctx.headers ?? ctx.request?.headers);
          const refusal = validateRegistrationBody(ctx.body, extraRedirectUris(), locale);
          if (refusal) throw new APIError("BAD_REQUEST", { error: refusal.error, error_description: refusal.description });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
