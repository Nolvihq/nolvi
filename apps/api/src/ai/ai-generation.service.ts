import { BadGatewayException, Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { AiProposalService, AiProviderError, AiUnavailableError, MalformedModelOutputError } from "@kessel/ai";
import { ACCOUNT_ERROR_CODE, type ProposalDto } from "@kessel/shared";
import { OrgAiService } from "../org-ai/org-ai.service";
import { UsageService } from "../quotas/usage.service";

// D-16, texte verbatim : sortie du modèle inexploitable après le réessai.
export const MALFORMED_OUTPUT_MESSAGE =
  "Le modèle n'a pas rendu une proposition exploitable. Réessayez ou rédigez à la main.";
// D-12 : message neutre, jamais de fournisseur ni de variable d'environnement.
const UNAVAILABLE_MESSAGE = "Génération IA indisponible.";

export interface GenerateRequest {
  dealId: string;
  templateId?: string | null;
  brief: string;
}

// Séquence de génération partagée par le contrôleur web et l'outil MCP (D-06) : réglage IA de l'org,
// quota réservé avant l'appel, génération, unité rendue si la génération n'a rien produit d'exploitable.
@Injectable()
export class AiGenerationService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(AiProposalService) private readonly ai: AiProposalService,
    @Inject(OrgAiService) private readonly orgAi: OrgAiService,
    @Inject(UsageService) private readonly usage: UsageService,
  ) {}

  async generate(orgId: string, req: GenerateRequest, _via: "web" | "mcp"): Promise<ProposalDto> {
    // D-26 : IA coupée pour l'org -> 403 avant tout appel au fournisseur (le brief ne sort pas).
    await this.orgAi.assertEnabled(orgId);
    // D-08 : une unité de quota par génération, réservée atomiquement avant l'appel (429 au-delà).
    const period = await this.usage.reserve(orgId, "AI");
    let providerResponses = 0;
    try {
      return await this.ai.generateForDeal(orgId, req.dealId, req.templateId, req.brief, () => {
        providerResponses += 1;
      });
    } catch (error: unknown) {
      // L'unité est rendue si le fournisseur n'a jamais répondu ou si sa sortie est restée inexploitable
      // (D-16) ; une fois une sortie exploitable payée, une erreur de persistance garde l'unité.
      const isMalformed = error instanceof MalformedModelOutputError;
      if (providerResponses === 0 || isMalformed) await this.usage.release(orgId, "AI", period);
      throw this.toHttpError(error);
    }
  }

  private toHttpError(error: unknown): unknown {
    if (error instanceof MalformedModelOutputError) {
      return new BadGatewayException({
        code: ACCOUNT_ERROR_CODE.MODEL_OUTPUT_MALFORMED,
        message: MALFORMED_OUTPUT_MESSAGE,
      });
    }
    if (error instanceof AiUnavailableError || error instanceof AiProviderError) {
      return new ServiceUnavailableException({
        code: ACCOUNT_ERROR_CODE.AI_PROVIDER_UNAVAILABLE,
        message: UNAVAILABLE_MESSAGE,
      });
    }
    return error;
  }
}
