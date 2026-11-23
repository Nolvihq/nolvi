import type { Provider, Type } from "@nestjs/common";
import { McpAuditService } from "./mcp-audit.service";
import { McpAuthGuard } from "./mcp-auth.guard";
import { McpConnectionsController } from "./mcp-connections.controller";
import { McpConnectionsService } from "./mcp-connections.service";
import { McpConsentController } from "./mcp-consent.controller";
import { McpConsentService } from "./mcp-consent.service";
import { McpController } from "./mcp.controller";
import { McpServerFactory } from "./mcp-server.factory";
import { McpSettingsController } from "./mcp-settings.controller";
import { McpThrottlerGuard } from "./mcp-throttler.guard";
import { McpToolContext } from "./mcp-tool-context";
import { WellKnownController } from "./well-known.controller";

// Même forme que DATA_EXPORTS_* : pas de module Nest dédié, AppModule étale ces deux tableaux. Les services de
// domaine sont des providers plats d'AppModule ; les redéclarer en créerait une seconde instance.
// Plan 05 : seule édition de app.module.ts par le chantier MCP. Les plans suivants n'éditent que ce fichier.
export const MCP_PROVIDERS: Provider[] = [
  McpAuthGuard,
  McpThrottlerGuard,
  McpServerFactory,
  McpToolContext,
  McpAuditService,
  McpConsentService,
  McpConnectionsService,
];
export const MCP_CONTROLLERS: Type<unknown>[] = [
  McpController,
  WellKnownController,
  McpConsentController,
  McpConnectionsController,
  McpSettingsController,
];
