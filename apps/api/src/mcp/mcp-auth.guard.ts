import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { basePrisma } from "@kessel/db";
import { getMemberRole } from "../rbac/member-role";
import type { McpPrincipal, McpRole, RequestWithMcp } from "./mcp-principal";

// McpAuthGuard — authentifie /mcp (D-01). Seule l'authentification Bearer ouvre le MCP : le cookie de session web
// est ignoré (pas de CSRF possible, T-05-14). Voie clé API ici ; la voie JWT OAuth s'ajoute au plan 06.
//
// Sécurité :
//  - 401 UNIFORME (même corps, même en-tête) pour toute identification qui échoue : absente, mal formée,
//    inconnue, révoquée (anti-énumération).
//  - Lookup par hash unique (basePrisma : keyHash est @unique sans orgId, l'org est ce qu'on cherche).
//  - Interrupteur MCP de l'org et rôle relus en base à chaque requête (pas de cache) : un membre retiré
//    perd l'accès à l'appel suivant.
//  - Jeton et hash ne sont jamais journalisés.

const KEY_PREFIX = "Bearer ksl_live_";

// D-05 : message exact affiché à l'utilisateur de l'assistant quand le propriétaire a coupé le MCP.
export const MCP_DISABLED_MESSAGE =
  "Les connexions d'assistants sont désactivées pour cette organisation. Demandez au propriétaire de les réactiver dans Kessel, page Assistants connectés.";
const MCP_REFUSAL_JSON_RPC_CODE = -32001;
const MCP_FORBIDDEN_MESSAGE = "Accès refusé.";

type ApiKeyRow = NonNullable<Awaited<ReturnType<typeof basePrisma.apiKey.findUnique>>>;

function jsonRpcRefusal(message: string) {
  return { jsonrpc: "2.0", error: { code: MCP_REFUSAL_JSON_RPC_CODE, message }, id: null };
}

function resourceMetadataUrl(): string {
  const base = (process.env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "");
  return `${base}/.well-known/oauth-protected-resource/mcp`;
}

function asRole(value: string): McpRole {
  return value === "owner" || value === "viewer" ? value : "member";
}

@Injectable()
export class McpAuthGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<RequestWithMcp>();
    const res = http.getResponse<ServerResponse>();

    const apiKey = await this.findApiKey(req.headers.authorization);
    if (!apiKey) {
      // L'en-tête est posé avant de lever : le filtre d'exceptions ne le retire pas.
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadataUrl()}"`);
      throw new UnauthorizedException();
    }

    // D-05 : interrupteur lu en base à chaque appel, avant le rôle.
    const org = await basePrisma.organization.findUnique({ where: { id: apiKey.orgId }, select: { mcpEnabled: true } });
    if (!org?.mcpEnabled) throw new ForbiddenException(jsonRpcRefusal(MCP_DISABLED_MESSAGE));

    const principal = await this.toPrincipal(apiKey);
    // Clé valide mais créateur qui n'est plus membre de l'org : accès refusé (T-05-16).
    if (!principal) throw new ForbiddenException(jsonRpcRefusal(MCP_FORBIDDEN_MESSAGE));

    req.mcpPrincipal = principal;
    return true;
  }

  private async findApiKey(authorization: string | undefined): Promise<ApiKeyRow | null> {
    if (!authorization?.startsWith(KEY_PREFIX)) return null;

    const keyHash = createHash("sha256").update(authorization.slice("Bearer ".length)).digest("hex");
    const apiKey = await basePrisma.apiKey.findUnique({ where: { keyHash } });
    return apiKey && apiKey.revokedAt === null ? apiKey : null;
  }

  private async toPrincipal(apiKey: ApiKeyRow): Promise<McpPrincipal | null> {
    const base = {
      kind: "api_key",
      orgId: apiKey.orgId,
      apiKeyId: apiKey.id,
      connectionId: null,
      clientId: null,
    } as const;

    // Clé sans utilisateur rattaché (clé historique, U-09) : lecture seule.
    if (apiKey.userId === null) return { ...base, userId: null, role: "viewer", readOnly: true };

    const role = await getMemberRole(apiKey.orgId, apiKey.userId);
    if (role === null) return null;
    return { ...base, userId: apiKey.userId, role: asRole(role), readOnly: false };
  }
}
