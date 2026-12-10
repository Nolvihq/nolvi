import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Query,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { UseFilters, UseGuards } from "@nestjs/common";
import { ProjectsService } from "@nolvi/projects";
import type { ProjectDto } from "@nolvi/shared";
import { ApiKeyGuard } from "./guards/api-key.guard";
import { ApiKeyThrottlerGuard } from "./guards/api-key-throttler.guard";
import { ApiOrg } from "./decorators/api-org.decorator";
import { ApiKeyUser, requireApiKeyCreator } from "./api-key-principal";
import { V1ExceptionFilter } from "./v1-exception.filter";
import { PaginationDto } from "./dto/pagination.dto";
import { ok, paginated } from "./api-response";

// V1ProjectsController (API-02) — GET /api/v1/projects (list + detail). NO POST.
//
// Les projets sont créés par la signature d'une proposition (PROJ-01) — pas directement via l'API v1
// (per 05-CONTEXT.md surface). Lecture seule pour les partenaires.
//
// Même pattern que V1DealsController : @AllowAnonymous + ApiKeyGuard PREMIER + @Throttle par clé.
// Isolation org via @ApiOrg() → ProjectsService.listProjects/getProject(orgId, ...).
// getProject cross-org → null → 404 (T-5-v1-xtenant / T-5-v1-enum).
// Rôle du créateur de la clé : relu à chaque appel (requireApiKeyCreator) ; un ex-membre est refusé (403), un lecteur et
// une clé historique lisent.
// A3 (T-07-11) : le taux horaire est interne à l'agence, jamais publié aux partenaires.
type PublicProject = Omit<ProjectDto, "hourlyRate">;

function toPublicProject(project: ProjectDto): PublicProject {
  const { hourlyRate: _hourlyRate, ...rest } = project;
  void _hourlyRate;
  return rest;
}

@Controller("api/v1/projects")
@AllowAnonymous()
@UseFilters(V1ExceptionFilter)
@UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard)
@Throttle({ default: { ttl: 60_000, limit: Number(process.env.API_RATE_LIMIT_PER_MIN ?? 100) } })
export class V1ProjectsController {
  constructor(@Inject(ProjectsService) private readonly projects: ProjectsService) {}

  @Get()
  async list(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Query() q: PaginationDto) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const all = await this.projects.listProjects(orgId);
    const start = (q.page - 1) * q.limit;
    return paginated(all.slice(start, start + q.limit).map(toPublicProject), all.length, q.page, q.limit);
  }

  @Get(":id")
  async detail(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Param("id") id: string) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const project = await this.projects.getProject(orgId, id);
    if (!project) throw new NotFoundException();
    return ok(toPublicProject(project));
  }
}
