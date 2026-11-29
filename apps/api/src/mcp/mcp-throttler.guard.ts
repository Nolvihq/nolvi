import { Injectable } from "@nestjs/common";
import { ThrottlerGuard, type ThrottlerRequest } from "@nestjs/throttler";
import type { McpPrincipal } from "./mcp-principal";

// McpThrottlerGuard (T-05-18) — limite par connexion ou par clé, pas par IP : Claude.ai et ChatGPT sortent
// d'adresses partagées. Doit s'exécuter APRÈS McpAuthGuard : @UseGuards(McpAuthGuard, McpThrottlerGuard).
@Injectable()
export class McpThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const principal = req["mcpPrincipal"] as McpPrincipal | undefined;
    return principal?.connectionId ?? principal?.apiKeyId ?? String(req["ip"]);
  }
}

// Multiple de la limite par connexion accordé à une même IP avant authentification : Claude.ai et ChatGPT sortent
// d'adresses partagées par de nombreux utilisateurs, la limite par IP doit donc rester bien au-dessus de la limite
// par connexion et ne viser que l'inondation.
export const MCP_PRE_AUTH_LIMIT_FACTOR = 10;

// McpPreAuthThrottlerGuard (WR-03) — limite par IP, AVANT McpAuthGuard : une requête au jeton invalide, inconnu ou
// expiré coûte une lecture ApiKey ou une vérification JWKS ; sans cette limite elle n'était jamais comptée. Le
// compteur est distinct de celui de McpThrottlerGuard (clé préfixée « ip: »). Ordre :
// @UseGuards(McpPreAuthThrottlerGuard, McpAuthGuard, McpThrottlerGuard).
@Injectable()
export class McpPreAuthThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    return `ip:${String(req["ip"])}`;
  }

  protected override handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    return super.handleRequest({ ...requestProps, limit: requestProps.limit * MCP_PRE_AUTH_LIMIT_FACTOR });
  }
}
