import {
  Body,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { ProposalsService } from "@nolvi/proposals";
import { ApiOrg } from "./decorators/api-org.decorator";
import { V1Controller } from "./decorators/v1-controller.decorator";
import { ApiKeyUser, requireApiKeyCreator } from "./api-key-principal";
import { PaginationDto } from "./dto/pagination.dto";
import { ok, paginated } from "./api-response";
import { CreateProposalDto } from "../proposals/dto/create-proposal.dto";

type ProposalWithLines = { lines: ReadonlyArray<{ needsReview?: boolean }> };

// Contrat partenaire : needsReview est un marqueur interne (D-07, ligne IA à vérifier), jamais publié
// sur /api/v1 (05 IN-05). Le web et les outils MCP le lisent par le service, pas par cette route.
function toPublicProposal<T extends ProposalWithLines>(proposal: T) {
  return {
    ...proposal,
    lines: proposal.lines.map(({ needsReview: _needsReview, ...line }) => line),
  };
}

// V1ProposalsController (API-02) — GET /api/v1/proposals (list + detail) + POST /api/v1/proposals.
//
// Même pattern que V1DealsController : @AllowAnonymous + ApiKeyGuard PREMIER + @Throttle par clé.
// Isolation org via @ApiOrg() → ProposalsService.listProposals/getProposal/createProposal(orgId, ...).
// getProposal cross-org → null → 404 (T-5-v1-xtenant / T-5-v1-enum).
//
// Rôle du créateur de la clé : relu à chaque appel (requireApiKeyCreator). Ex-membre : 403 partout ; lecteur et clé
// historique : lectures permises ; le POST les refuse.
@V1Controller("proposals")
export class V1ProposalsController {
  constructor(@Inject(ProposalsService) private readonly proposals: ProposalsService) {}

  @Get()
  async list(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Query() q: PaginationDto) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const all = await this.proposals.listProposals(orgId);
    const start = (q.page - 1) * q.limit;
    return paginated(all.slice(start, start + q.limit).map(toPublicProposal), all.length, q.page, q.limit);
  }

  @Get(":id")
  async detail(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Param("id") id: string) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const proposal = await this.proposals.getProposal(orgId, id);
    if (!proposal) throw new NotFoundException();
    return ok(toPublicProposal(proposal));
  }

  @Post()
  async create(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Body() dto: CreateProposalDto) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });
    // 07.1 WR-02 : un partenaire ne pose aucune ligne ni needsReview (marqueur interne, illisible sur /api/v1).
    // CreateProposalDto ne déclare pas `lines` (le ValidationPipe les retire) ; on ne transmet que ces trois champs
    // pour que l'ajout futur d'un champ au DTO n'ouvre pas ce chemin sans décision explicite.
    const { dealId, title, bodyJson } = dto;
    return ok(toPublicProposal(await this.proposals.createProposal(orgId, { dealId, title, bodyJson })));
  }
}
