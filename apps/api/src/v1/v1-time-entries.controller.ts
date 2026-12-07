import { BadRequestException, Controller, Get, Inject, NotFoundException, Query, UseFilters, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { validateWindow, type TimeEntryViewDto } from "@nolvi/shared";
import { TimeEntriesReadService } from "../time-entries/time-entries-read.service";
import { ListTimeEntriesQuery } from "../time-entries/dto/list-time-entries.query";
import { ApiKeyGuard } from "./guards/api-key.guard";
import { ApiKeyThrottlerGuard } from "./guards/api-key-throttler.guard";
import { ApiOrg } from "./decorators/api-org.decorator";
import { ApiKeyUser, requireApiKeyCreator } from "./api-key-principal";
import { V1ExceptionFilter } from "./v1-exception.filter";
import { paginated } from "./api-response";
import { PaginationDto } from "./dto/pagination.dto";

// Copie sans le taux horaire : donnée de salaire interne, jamais exposée aux connecteurs (écart assumé avec le MCP,
// qui le renvoie). Les autres champs restent ceux de list_time_entries.
function withoutHourlyRate<T extends { hourlyRate: string }>(entry: T): Omit<T, "hourlyRate"> {
  const { hourlyRate: _hourlyRate, ...rest } = entry;
  return rest;
}

// V1TimeEntriesController (INT-02) : temps par clé API, GET /api/v1/time-entries.
//
// Mêmes règles que l'outil MCP list_time_entries : la clé lit les saisies de son créateur ; lire celles d'un autre
// membre est réservé à l'owner (sinon 404, comme un inconnu) ; une clé historique sans utilisateur reçoit une page
// vide ; la fenêtre from/to passe par validateWindow (deux bornes, dates valides, 12 mois au plus).
//
// Garde du créateur en lecture : parité avec le garde MCP. Un créateur qui n'est plus membre est refusé (403), un
// lecteur lit ses propres saisies, une clé historique est acceptée.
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
  constructor(@Inject(TimeEntriesReadService) private readonly timeEntriesRead: TimeEntriesReadService) {}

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
}
