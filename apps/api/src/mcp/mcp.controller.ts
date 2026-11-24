import type { ServerResponse } from "node:http";
import { All, Controller, Inject, Logger, Req, Res, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler, type NodeMcpRequestHandler } from "@modelcontextprotocol/node";
import { McpAuthGuard } from "./mcp-auth.guard";
import { principalFromAuthInfo, toAuthInfo, type RequestWithMcp } from "./mcp-principal";
import { McpServerFactory } from "./mcp-server.factory";
import { McpPreAuthThrottlerGuard, McpThrottlerGuard } from "./mcp-throttler.guard";

// McpController — POST /mcp, sans état (SDK v2). Authentification par McpAuthGuard, jamais par la session web.
// Le corps est déjà parsé par body-parser (main.ts) : on le transmet au SDK. Le principal transite par `req.auth`
// (authInfo) et est relu dans la fabrique, une fois par requête. Trois gardes, dans l'ordre : limite par IP avant
// authentification, authentification, limite par connexion ou clé.
@Controller("mcp")
@AllowAnonymous()
@UseGuards(McpPreAuthThrottlerGuard, McpAuthGuard, McpThrottlerGuard)
@Throttle({ default: { ttl: 60_000, limit: Number(process.env.API_RATE_LIMIT_PER_MIN ?? 100) } })
export class McpController {
  private readonly handle: NodeMcpRequestHandler;

  constructor(@Inject(McpServerFactory) factory: McpServerFactory) {
    const logger = new Logger("Mcp");
    const handler = createMcpHandler((ctx) => factory.create(principalFromAuthInfo(ctx.authInfo)), {
      onerror: (error) => logger.warn(`Erreur MCP : ${error.name}`),
    });
    this.handle = toNodeHandler(handler, { onerror: (error) => logger.error(`Erreur transport MCP : ${error.name}`) });
  }

  @All()
  async serve(@Req() req: RequestWithMcp, @Res() res: ServerResponse): Promise<void> {
    if (req.mcpPrincipal) req.auth = toAuthInfo(req.mcpPrincipal);
    await this.handle(req, res, req.body);
  }
}
