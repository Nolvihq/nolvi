import { Body, Controller, Inject, Post } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { ProposalDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { AiGenerationService } from "../ai/ai-generation.service";
import { GenerateProposalDto } from "./dto/generate-proposal.dto";

// POST /api/proposals/generate (PROP-04/05/06, AI-02) — controller DÉDIÉ.
//
// Pourquoi un controller séparé (et non une route sur ProposalsController) : ProposalsController
// déclare des routes paramétrées `:id` ; ajouter "generate" risquerait une collision d'ordre de
// matching. Un controller dédié sur le MÊME préfixe `api/proposals` isole proprement la route
// (Pitfall 5 RESEARCH). Derrière l'AuthGuard global, scopé forOrg via AiProposalService.
//
// Toute la séquence (réglage IA, quota, appel, unité rendue, erreurs neutres) vit dans
// AiGenerationService, partagé avec l'outil MCP generate_proposal_draft (D-06).
@Controller("api/proposals")
export class AiProposalsController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(AiGenerationService) private readonly aiGeneration: AiGenerationService) {}

  @Post("generate")
  generate(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: GenerateProposalDto,
  ): Promise<ProposalDto> {
    return this.aiGeneration.generate(requireOrg(session), dto, "web");
  }
}
