import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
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
//  - Le rôle est relu en base à chaque requête (pas de cache) : un membre retiré perd l'accès à l'appel suivant.
//  - Jeton et hash ne sont jamais journalisés.

const KEY_PREFIX = "Bearer ksl_live_";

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

    const principal = await this.resolveApiKey(req.headers.authorization);
    if (!principal) {
      // L'en-tête est posé avant de lever : le filtre d'exceptions ne le retire pas.
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadataUrl()}"`);
      throw new UnauthorizedException();
    }

    req.mcpPrincipal = principal;
    return true;
  }

  private async resolveApiKey(authorization: string | undefined): Promise<McpPrincipal | null> {
    if (!authorization?.startsWith(KEY_PREFIX)) return null;

    const keyHash = createHash("sha256").update(authorization.slice("Bearer ".length)).digest("hex");
    const apiKey = await basePrisma.apiKey.findUnique({ where: { keyHash } });
    if (!apiKey || apiKey.revokedAt !== null) return null;

    // Clé sans utilisateur rattaché (clé historique, U-09) : lecture seule.
    if (apiKey.userId === null) {
      return {
        kind: "api_key",
        orgId: apiKey.orgId,
        userId: null,
        role: "viewer",
        readOnly: true,
        apiKeyId: apiKey.id,
        connectionId: null,
        clientId: null,
      };
    }

    const role = await getMemberRole(apiKey.orgId, apiKey.userId);
    if (role === null) return null;
    return {
      kind: "api_key",
      orgId: apiKey.orgId,
      userId: apiKey.userId,
      role: asRole(role),
      readOnly: false,
      apiKeyId: apiKey.id,
      connectionId: null,
      clientId: null,
    };
  }
}
