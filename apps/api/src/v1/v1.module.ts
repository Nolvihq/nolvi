import { Module } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import { CrmService } from "@nolvi/crm";
import {
  DeliveryService,
  OutcomeService,
  PdfService,
  ProposalsService,
  SigningService,
  StorageService,
} from "@nolvi/proposals";
import { ProjectsService } from "@nolvi/projects";
import { McpAuditService } from "../mcp/mcp-audit.service";
import { ApiKeyService } from "./api-key.service";
import { ApiKeyGuard } from "./guards/api-key.guard";
import { ApiKeyThrottlerGuard } from "./guards/api-key-throttler.guard";
import { ApiKeysController } from "../settings/api-keys.controller";
import { V1ContactsController } from "./v1-contacts.controller";
import { V1DealsController } from "./v1-deals.controller";
import { V1ProposalsController } from "./v1-proposals.controller";
import { V1ProjectsController } from "./v1-projects.controller";
import { V1OpenApiController } from "./v1-openapi.controller";

// V1Module — API publique versionnée /api/v1/* + dashboard gestion clés API /api/settings/api-keys.
//
// ThrottlerModule.forRootAsync : limite configurée via API_RATE_LIMIT_PER_MIN (env, défaut 100).
// Lue à l'initialisation du module (dynamic import via useFactory) pour permettre l'override en test
// (v1-deals.spec.ts pose API_RATE_LIMIT_PER_MIN=5 avant bootTestApp → dynamic import).
//
// Domain services fournis explicitement (CrmService, ProposalsService, ProjectsService + deps) :
// AppModule et V1Module ne partagent PAS les providers automatiquement (pas de SharedModule) —
// il faut les déclarer ici pour que le DI NestJS les résolve dans les controllers v1.
//
// ProposalsService nécessite ses dépendances (PdfService, SigningService, StorageService,
// DeliveryService, OutcomeService) — miroir du provider set dans AppModule.
//
// V1OpenApiController : GET /api/v1/openapi.json, spec OpenAPI publique sans clé (INT-05).
//
// Guards exportés : ApiKeyGuard + ApiKeyThrottlerGuard pour consommation inter-module.
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      useFactory: () => {
        const limit = parseInt(process.env.API_RATE_LIMIT_PER_MIN ?? "100", 10);
        return [{ ttl: 60_000, limit }];
      },
    }),
  ],
  controllers: [
    ApiKeysController,
    V1ContactsController,
    V1DealsController,
    V1ProposalsController,
    V1ProjectsController,
    V1OpenApiController,
  ],
  providers: [
    ApiKeyService,
    ApiKeyGuard,
    ApiKeyThrottlerGuard,
    // Domain services (explicit — not auto-shared from AppModule)
    CrmService,
    ProposalsService,
    PdfService,
    SigningService,
    StorageService,
    DeliveryService,
    OutcomeService,
    ProjectsService,
    // Journal d'audit des écritures par clé (MD-03) : sans état, une instance par module.
    McpAuditService,
  ],
  exports: [ApiKeyService, ApiKeyGuard, ApiKeyThrottlerGuard],
})
export class V1Module {}
