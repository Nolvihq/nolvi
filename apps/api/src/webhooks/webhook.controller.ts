import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  UseFilters,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { ApiKeyGuard } from "../v1/guards/api-key.guard";
import { ApiKeyThrottlerGuard } from "../v1/guards/api-key-throttler.guard";
import { ApiOrg } from "../v1/decorators/api-org.decorator";
import { ApiKeyUser, requireApiKeyCreator } from "../v1/api-key-principal";
import { V1ExceptionFilter } from "../v1/v1-exception.filter";
import { WebhookService } from "./webhook.service";
import { CreateWebhookEndpointDto } from "./dto/create-webhook-endpoint.dto";

// WebhookController — POST/GET/PATCH/DELETE /api/v1/webhooks + GET deliveries + POST replay.
//
// Authentification (Pitfall 1) :
//   @AllowAnonymous : bypass AuthGuard global Better Auth (clé API != session BA).
//   @UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard) : ApiKeyGuard PREMIER → injecte apiOrgId.
//
// T-5-replay-xtenant : replay vérifie que la delivery.endpoint.orgId === apiOrgId (via JOIN).
//   Cross-org → 404 (anti-énumération — le WebhookService lève NotFoundException).
//
// Rôle du créateur de la clé : relu à chaque appel (requireApiKeyCreator). Ex-membre : 403 partout ; les lectures
// (liste, livraisons) acceptent un lecteur et une clé historique ; création, activation, suppression et rejeu les
// refusent (un lecteur ou une clé sans utilisateur ne pointe pas un endpoint d'exfiltration).
//
// Limite de débit (MD-01) : 20 requêtes par minute et par clé, posées ici sur le contrôleur. Elles ne dépendent ni de
// API_RATE_LIMIT_PER_MIN (qui règle les autres routes v1) ni de l'ordre d'import des modules : sans @Throttle, la limite
// venait du ThrottlerModule d'AppModule, résolu par hasard avant celui de V1Module. La gestion des endpoints est un
// usage de configuration, pas un flux de données : 20 par minute suffisent et gardent l'exfiltration lente.
//
// Route ordering : GET "deliveries" AVANT GET ":id" pour éviter le conflit de route.

const WEBHOOK_ROUTES_LIMIT_PER_MIN = 20;

@Controller("api/v1/webhooks")
@AllowAnonymous()
@UseFilters(V1ExceptionFilter)
@UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard)
@Throttle({ default: { ttl: 60_000, limit: WEBHOOK_ROUTES_LIMIT_PER_MIN } })
export class WebhookController {
  constructor(
    @Inject(WebhookService) private readonly svc: WebhookService,
  ) {}

  /** POST /api/v1/webhooks — crée un endpoint avec secret chiffré. 201 + plaintext secret once. */
  @Post()
  @HttpCode(201)
  async create(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Body() dto: CreateWebhookEndpointDto) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });
    return this.svc.createEndpoint(orgId, dto);
  }

  /** GET /api/v1/webhooks — liste les endpoints (sans secret). */
  @Get()
  async list(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    return this.svc.listEndpoints(orgId);
  }

  /** PATCH /api/v1/webhooks/:id — active/désactive un endpoint. */
  @Patch(":id")
  async toggle(
    @ApiOrg() orgId: string,
    @ApiKeyUser() creatorUserId: string | null,
    @Param("id") id: string,
    @Body() body: { active: boolean },
  ) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });
    await this.svc.setActive(orgId, id, body.active);
  }

  /** DELETE /api/v1/webhooks/:id — supprime un endpoint. Cross-org → 404. */
  @Delete(":id")
  @HttpCode(200)
  async remove(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Param("id") id: string) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });
    await this.svc.deleteEndpoint(orgId, id);
    return { success: true };
  }

  // IMPORTANT: GET "deliveries" DOIT être déclaré AVANT GET ":id" pour éviter que NestJS
  // capture "deliveries" comme un param :id.

  /** GET /api/v1/webhooks/deliveries — liste les livraisons de l'org. */
  @Get("deliveries")
  async deliveries(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    return this.svc.listDeliveries(orgId);
  }

  /** POST /api/v1/webhooks/deliveries/:id/replay — rejoue une livraison. Cross-org → 404. */
  @Post("deliveries/:id/replay")
  @HttpCode(200)
  async replay(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Param("id") id: string) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });
    await this.svc.replayDelivery(orgId, id);
    return { success: true };
  }
}
