import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { UseFilters, UseGuards } from "@nestjs/common";
import { CrmService } from "@nolvi/crm";
import { OutcomeService } from "@nolvi/proposals";
import type { DealInput } from "@nolvi/shared";
import { ApiKeyGuard } from "./guards/api-key.guard";
import { ApiKeyThrottlerGuard } from "./guards/api-key-throttler.guard";
import { ApiOrg } from "./decorators/api-org.decorator";
import { ApiKeyId, ApiKeyUser, requireApiKeyCreator } from "./api-key-principal";
import { McpAuditService } from "../mcp/mcp-audit.service";
import { recordV1Write, V1_AUDIT_TOOLS } from "./v1-audit";
import { V1ExceptionFilter } from "./v1-exception.filter";
import { PaginationDto } from "./dto/pagination.dto";
import { ok, paginated } from "./api-response";
import { PatchDealV1Dto } from "./dto/patch-deal.dto";
import { CreateDealDto } from "../deals/dto/create-deal.dto";

// V1DealsController (API-02, INT-01) — GET /api/v1/deals (list + detail) + POST + PATCH /api/v1/deals.
//
// Authentification :
//   - @AllowAnonymous : bypass AuthGuard global Better Auth (clé API != session BA, Pitfall 1).
//   - @UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard) : ApiKeyGuard PREMIER → injecte apiKeyHash.
//   - @Throttle : 100 req/min par clé (via API_RATE_LIMIT_PER_MIN env, Pitfall 4).
//
// Isolation org (T-5-v1-xtenant) : @ApiOrg() extrait apiOrgId injecté par ApiKeyGuard → toutes
// les requêtes CrmService scoped orgId. getDeal cross-org → null → 404 (T-5-v1-enum).
//
// Pagination (T-5-v1-input) : PaginationDto @Max(100) → limit=500 → 400 ValidationPipe global.
// Slice in-memory sur la liste complète (KISS — datasets petits en self-host v0, Plan 03).
//
// PATCH /api/v1/deals/:id (INT-01) : title, status et amount seulement. Le rôle ACTUEL du créateur de la clé est
// relu avant toute lecture ou écriture (requireApiKeyCreator, allowViewer false : un lecteur n'écrit pas, et allowLegacy
// false : une clé historique sans utilisateur n'écrit pas non plus). Toutes les autres routes de ce contrôleur relisent le
// rôle aussi : lectures ouvertes au lecteur et à la clé historique, POST fermé comme le PATCH. Même chemin que le PATCH web : updateDeal, puis
// OutcomeService.recordLostForDeal quand le statut passe à LOST. Aucun événement n'est émis, comme le PATCH web. Chaque modification laisse
// une ligne d'audit `v1.patch_deal` (MD-03).
// Id inconnu, d'une autre organisation ou mal formé : le même 404.
@Controller("api/v1/deals")
@AllowAnonymous()
@UseFilters(V1ExceptionFilter)
@UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard)
@Throttle({ default: { ttl: 60_000, limit: Number(process.env.API_RATE_LIMIT_PER_MIN ?? 100) } })
export class V1DealsController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(CrmService) private readonly crm: CrmService,
    @Inject(OutcomeService) private readonly outcome: OutcomeService,
    @Inject(McpAuditService) private readonly audit: McpAuditService,
  ) {}

  @Get()
  async list(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Query() q: PaginationDto) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const all = await this.crm.listDeals(orgId);
    const start = (q.page - 1) * q.limit;
    return paginated(all.slice(start, start + q.limit), all.length, q.page, q.limit);
  }

  @Get(":id")
  async detail(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Param("id") id: string) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const deal = await this.crm.getDeal(orgId, id);
    if (!deal) throw new NotFoundException();
    return ok(deal);
  }

  @Post()
  async create(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Body() dto: CreateDealDto) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });
    return ok(await this.crm.createDeal(orgId, dto));
  }

  @Patch(":id")
  async update(
    @ApiOrg() orgId: string,
    @ApiKeyUser() creatorUserId: string | null,
    @Param("id", new ParseUUIDPipe({ exceptionFactory: () => new NotFoundException() })) id: string,
    @Body() dto: PatchDealV1Dto,
    @ApiKeyId() apiKeyId: string | null,
  ) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });

    // Seuls les trois champs publics, et seulement ceux qui sont fournis.
    const patch: Partial<DealInput> = {};
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.amount !== undefined) patch.amount = dto.amount;
    if (Object.keys(patch).length === 0) throw new BadRequestException({ i18nKey: "api.v1.empty_patch" });

    const existing = await this.crm.getDeal(orgId, id);
    if (!existing) throw new NotFoundException();
    const deal = await this.crm.updateDeal(orgId, id, patch);
    // Effet de bord flywheel comme le PATCH web ; la raison de perte n'existe pas dans le contrat public. Seulement sur la
    // TRANSITION vers LOST : un deal déjà LOST qui reçoit encore status LOST ne ré-enregistre pas la perte.
    if (patch.status === "LOST" && existing.status !== "LOST") await this.outcome.recordLostForDeal(orgId, id, undefined);
    // MD-03 : une ligne d'audit par modification (la clé et le créateur ne sont pas dans le deal).
    await recordV1Write(this.audit, {
      orgId,
      userId: creatorUserId,
      apiKeyId: apiKeyId ?? null,
      tool: V1_AUDIT_TOOLS.patchDeal,
      targetId: id,
    });
    return ok(deal);
  }
}
