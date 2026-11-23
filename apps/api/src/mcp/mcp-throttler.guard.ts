import { Injectable } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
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
