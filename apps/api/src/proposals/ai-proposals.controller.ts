import {
  Body,
  Controller,
  Inject,
  Post,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import { AiProposalService, AiUnavailableError } from "@kessel/ai";
import type { ProposalDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { OrgAiService } from "../org-ai/org-ai.service";
import { UsageService } from "../quotas/usage.service";
import { GenerateProposalDto } from "./dto/generate-proposal.dto";

// POST /api/proposals/generate (PROP-04/05/06, AI-02) — controller DÉDIÉ.
//
// Pourquoi un controller séparé (et non une route sur ProposalsController) : ProposalsController
// déclare des routes paramétrées `:id` ; ajouter "generate" risquerait une collision d'ordre de
// matching. Un controller dédié sur le MÊME préfixe `api/proposals` isole proprement la route
// (Pitfall 5 RESEARCH). Derrière l'AuthGuard global, scopé forOrg via AiProposalService.
//
// DÉGRADATION (T-4-degrade) : si la génération IA est indisponible (clé absente -> AiUnavailableError),
// on renvoie 503 avec un message clair SANS fuite (jamais le détail SDK ni le brief — T-4-leak). Le
// reste de l'API (CRM, propositions manuelles) reste 200 : l'app boote et sert sans clé.
@Controller("api/proposals")
export class AiProposalsController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(AiProposalService) private readonly ai: AiProposalService,
    @Inject(OrgAiService) private readonly orgAi: OrgAiService,
    @Inject(UsageService) private readonly usage: UsageService,
  ) {}

  @Post("generate")
  async generate(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: GenerateProposalDto,
  ): Promise<ProposalDto> {
    const orgId = requireOrg(session);
    // D-26 : IA coupée pour l'org -> 403 avant tout appel au fournisseur (le brief ne sort pas).
    await this.orgAi.assertEnabled(orgId);
    // D-08 : une unité de quota par génération, réservée atomiquement avant l'appel (429 au-delà).
    const period = await this.usage.reserve(orgId, "AI");
    let providerResponded = false;
    try {
      return await this.ai.generateForDeal(
        orgId,
        dto.dealId,
        dto.templateId,
        dto.brief,
        () => {
          providerResponded = true;
        },
      );
    } catch (error: unknown) {
      // Un appel qui échoue avant la réponse du fournisseur ne consomme pas de quota ; une fois le
      // fournisseur payé, une erreur de validation ou de persistance garde l'unité consommée.
      if (!providerResponded) await this.usage.release(orgId, "AI", period);
      // Clé absente (ou autre indisponibilité IA) -> 503 propre, pas de 500/crash, pas de fuite.
      if (error instanceof AiUnavailableError) {
        throw new ServiceUnavailableException(
          "Génération IA indisponible. Configurez ANTHROPIC_API_KEY pour activer cette fonctionnalité.",
        );
      }
      throw error;
    }
  }
}
