import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Post, Query, UseFilters, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { validateWindow, type TimeEntryViewDto } from "@nolvi/shared";
import { TimetrackService } from "@nolvi/timetrack";
import { TimeEntriesReadService } from "../time-entries/time-entries-read.service";
import { CreateTimeEntryDto } from "../time-entries/dto/create-time-entry.dto";
import { ListTimeEntriesQuery } from "../time-entries/dto/list-time-entries.query";
import { ApiKeyGuard } from "./guards/api-key.guard";
import { ApiKeyThrottlerGuard } from "./guards/api-key-throttler.guard";
import { ApiOrg } from "./decorators/api-org.decorator";
import { ApiKeyId, ApiKeyUser, requireApiKeyCreator } from "./api-key-principal";
import { McpAuditService } from "../mcp/mcp-audit.service";
import { recordV1Write, V1_AUDIT_TOOLS } from "./v1-audit";
import { V1ExceptionFilter } from "./v1-exception.filter";
import { ok, paginated } from "./api-response";
import { PaginationDto } from "./dto/pagination.dto";

// Copie sans le taux horaire : donnée de salaire interne, jamais exposée aux connecteurs (écart assumé avec le MCP,
// qui le renvoie). Les autres champs restent ceux de list_time_entries.
function withoutHourlyRate<T extends { hourlyRate: string }>(entry: T): Omit<T, "hourlyRate"> {
  const copy: Partial<T> = { ...entry };
  delete copy.hourlyRate;
  return copy as Omit<T, "hourlyRate">;
}

// V1TimeEntriesController (INT-02) : temps par clé API, GET et POST /api/v1/time-entries.
//
// Mêmes règles que l'outil MCP list_time_entries : la clé lit les saisies de son créateur ; lire celles d'un autre
// membre est réservé à l'owner (sinon 404, comme un inconnu) ; une clé historique sans utilisateur reçoit une page
// vide ; la fenêtre from/to passe par validateWindow (deux bornes, dates valides, 12 mois au plus).
//
// Garde du créateur en lecture : parité avec le garde MCP. Un créateur qui n'est plus membre est refusé (403), un
// lecteur lit ses propres saisies, une clé historique est acceptée.
//
// Écriture (POST) : la saisie est créée au nom du créateur de la clé, par le même service que l'outil MCP log_time
// (TimetrackService.createTimeEntry). Une clé historique, un créateur lecteur ou un ex-membre sont refusés (403), le
// rôle étant relu à chaque requête. Un projet non ACTIVE répond 400 avec le refus du domaine, traduit par le filtre.
//
// Audit (MD-03) : chaque saisie créée laisse une ligne dans McpAudit (outil `v1.log_time`, clé, créateur, saisie), comme
// l'outil MCP log_time.
//
// TimeEntriesReadService plafonne une liste à 1000 lignes avant la pagination REST : meta.total ne dépasse jamais 1000.
//
// Enregistré dans AppModule (V1_APP_CONTROLLERS) et non dans V1Module : TimeEntriesReadService est un provider plat
// d'AppModule. Isolation org : l'orgId ne vient que de @ApiOrg().
@Controller("api/v1/time-entries")
@AllowAnonymous()
@UseFilters(V1ExceptionFilter)
@UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard)
@Throttle({ default: { ttl: 60_000, limit: Number(process.env.API_RATE_LIMIT_PER_MIN ?? 100) } })
export class V1TimeEntriesController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(TimeEntriesReadService) private readonly timeEntriesRead: TimeEntriesReadService,
    @Inject(TimetrackService) private readonly timetrack: TimetrackService,
    @Inject(McpAuditService) private readonly audit: McpAuditService,
  ) {}

  // Deux @Query() : le ValidationPipe global (whitelist sans forbidNonWhitelisted) garde les champs de chaque DTO
  // et ignore ceux de l'autre sans répondre 400.
  @Get()
  async list(
    @ApiOrg() orgId: string,
    @ApiKeyUser() creatorUserId: string | null,
    @Query() page: PaginationDto,
    @Query() filter: ListTimeEntriesQuery,
  ) {
    const creator = await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    // Lire le temps d'un autre membre est réservé à l'owner ; sinon même réponse qu'un inconnu.
    if (filter.userId !== undefined && filter.userId !== creator.userId && creator.role !== "owner") {
      throw new NotFoundException();
    }
    if ((filter.from !== undefined || filter.to !== undefined) && !validateWindow(filter.from, filter.to).ok) {
      throw new BadRequestException({ i18nKey: "api.time.invalid_window" });
    }
    const target = filter.userId ?? creator.userId;
    // Clé historique sans utilisateur : aucune saisie ne lui appartient.
    if (target === null) return paginated([], 0, page.page, page.limit);
    const all: TimeEntryViewDto[] = await this.timeEntriesRead.list(orgId, {
      userId: target,
      from: filter.from,
      to: filter.to,
      projectId: filter.projectId,
      status: filter.status,
    });
    const start = (page.page - 1) * page.limit;
    return paginated(all.slice(start, start + page.limit).map(withoutHourlyRate), all.length, page.page, page.limit);
  }

  @Post()
  async create(
    @ApiOrg() orgId: string,
    @ApiKeyUser() creatorUserId: string | null,
    @Body() dto: CreateTimeEntryDto,
    @ApiKeyId() apiKeyId: string | null,
  ) {
    const creator = await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });
    // Mêmes quatre champs que l'outil MCP log_time : taskId et billable du corps ne sont jamais appliqués.
    const { projectId, date, durationMinutes, description } = dto;
    // Le refus du domaine (projet clos, projet inconnu) porte sa clé i18n : V1ExceptionFilter la traduit, rien à attraper.
    const entry = await this.timetrack.createTimeEntry(orgId, creator.userId as string, {
      projectId,
      date,
      durationMinutes,
      description,
    });
    // MD-03 : une ligne d'audit par saisie créée, comme l'outil MCP log_time.
    await recordV1Write(this.audit, {
      orgId,
      userId: creator.userId,
      apiKeyId: apiKeyId ?? null,
      tool: V1_AUDIT_TOOLS.logTime,
      targetId: entry.id,
    });
    return ok(withoutHourlyRate(entry));
  }
}
