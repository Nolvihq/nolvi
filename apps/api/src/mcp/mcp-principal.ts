import type { IncomingMessage } from "node:http";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { ApiLocale } from "../i18n/locale";

// Identité résolue par McpAuthGuard (clé API, jeton OAuth au plan 06). L'org vient d'ici et de nulle part ailleurs (D-03).
export type McpRole = "owner" | "member" | "viewer";

// Rôle Better Auth vers rôle MCP, correspondance unique du garde et de l'écran de consentement (05 IN-06).
// owner et viewer se correspondent à eux-mêmes, toute autre valeur devient member : jamais d'élargissement.
export function toMcpRole(value: string): McpRole {
  return value === "owner" || value === "viewer" ? value : "member";
}

export interface McpPrincipal {
  kind: "api_key" | "oauth";
  orgId: string;
  userId: string | null;
  role: McpRole;
  readOnly: boolean;
  apiKeyId: string | null;
  connectionId: string | null;
  clientId: string | null;
  // Langue de l'organisation (defaultLocale) : tout ce que l'assistant lit est rendu dans cette langue (I18N-01, D-24).
  locale: ApiLocale;
}

// Requête Node portant le principal et, pour le SDK, `auth` (transmis tel quel comme `authInfo`).
export type RequestWithMcp = IncomingMessage & {
  body?: unknown;
  ip?: string;
  mcpPrincipal?: McpPrincipal;
  auth?: AuthInfo;
};

// Le jeton brut n'est jamais recopié dans authInfo : le SDK n'en a pas besoin, les outils lisent le principal.
export function toAuthInfo(principal: McpPrincipal): AuthInfo {
  return {
    token: "",
    clientId: principal.clientId ?? principal.apiKeyId ?? "api-key",
    scopes: principal.readOnly ? ["kessel:read"] : ["kessel:read", "kessel:write"],
    extra: { principal },
  };
}

export function principalFromAuthInfo(authInfo: AuthInfo | undefined): McpPrincipal {
  const principal = authInfo?.extra?.principal;
  // i18n-ignore: erreur interne de développeur, jamais lue par l'assistant
  if (!principal) throw new Error("Principal MCP absent : McpAuthGuard n'a pas tourné.");
  return principal as McpPrincipal;
}
