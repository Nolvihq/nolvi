import type { Type } from "@nestjs/common";
import { V1InvoicesController } from "./v1-invoices.controller";

// Contrôleurs v1 qui dépendent de services plats d'AppModule (InvoicesReadService) : AppModule les étale dans
// `controllers`, comme MCP_CONTROLLERS, au lieu de les déclarer dans V1Module qui ne voit pas ces providers.
// Les gardes (ApiKeyGuard, ApiKeyThrottlerGuard) se résolvent entre modules, comme pour WebhookController.
export const V1_APP_CONTROLLERS: Type<unknown>[] = [V1InvoicesController];
