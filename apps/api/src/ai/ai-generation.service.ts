import {
  BadGatewayException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { forOrg } from "@kessel/db";
import { AiProposalService, AiProviderError, AiUnavailableError, MalformedModelOutputError } from "@kessel/ai";
import { ACCOUNT_ERROR_CODE, type ProposalDto } from "@kessel/shared";
import { toApiLocale } from "../i18n/locale";
import { InstanceConfigService } from "../instance/instance-config.service";
import { OrgAiService } from "../org-ai/org-ai.service";
import { QuotaExceededException, UsageService } from "../quotas/usage.service";

// D-16, texte verbatim : sortie du modèle inexploitable après le réessai. Le texte français reste le repli ;
// la réponse est traduite par la clé `ai.malformed_output` dans la langue de la requête.
export const MALFORMED_OUTPUT_MESSAGE =
  "Le modèle n'a pas rendu une proposition exploitable. Réessayez ou rédigez à la main.";
// D-12 : message neutre, jamais de fournisseur ni de variable d'environnement. Clé `ai.unavailable`.
const UNAVAILABLE_MESSAGE = "Génération IA indisponible.";

export interface GenerateRequest {
  dealId: string;
  templateId?: string | null;
  brief: string;
}

export type GenerationChannel = "web" | "mcp";

// "error" : échec non lié au fournisseur (persistance, lecture de la grille) ; l'erreur d'origine est relancée.
type GenerationOutcome =
  | "ok"
  | "malformed_final"
  | "provider_error"
  | "quota"
  | "disabled"
  | "not_configured"
  | "error";

interface GenerationContext {
  provider: string | null;
  model: string | null;
  orgId: string;
  dealId: string;
  via: GenerationChannel;
}

interface GenerationFigures {
  providerResponses: number;
  unitConsumed: boolean;
  lineCount: number;
  flaggedLineCount: number;
}

const NO_FIGURES: GenerationFigures = { providerResponses: 0, unitConsumed: false, lineCount: 0, flaggedLineCount: 0 };

// Séquence de génération partagée par le contrôleur web et l'outil MCP (D-06) : instance configurée,
// réglage IA de l'org, quota réservé avant l'appel, génération, unité rendue si la génération n'a rien
// produit d'exploitable. Chaque refus tombe avant que le brief ne sorte de Kessel (D-05, T-05-36).
@Injectable()
export class AiGenerationService {
  private readonly logger = new Logger(AiGenerationService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(AiProposalService) private readonly ai: AiProposalService,
    @Inject(OrgAiService) private readonly orgAi: OrgAiService,
    @Inject(UsageService) private readonly usage: UsageService,
    @Inject(InstanceConfigService) private readonly instance: InstanceConfigService,
  ) {}

  async generate(orgId: string, req: GenerateRequest, via: GenerationChannel): Promise<ProposalDto> {
    const { aiConfigured, ai } = this.instance.get();
    const context: GenerationContext = { provider: ai.kind, model: ai.model, orgId, dealId: req.dealId, via };
    const period = await this.admit(context, aiConfigured);

    let providerResponses = 0;
    try {
      const locale = await this.orgLocale(orgId);
      const proposal = await this.ai.generateForDeal(
        orgId,
        req.dealId,
        req.templateId,
        req.brief,
        () => {
          providerResponses += 1;
        },
        locale,
      );
      this.logResult(context, "ok", {
        providerResponses,
        unitConsumed: true,
        lineCount: proposal.lines.length,
        flaggedLineCount: proposal.lines.filter((line) => line.needsReview).length,
      });
      return proposal;
    } catch (error: unknown) {
      // L'unité est rendue si le fournisseur n'a jamais répondu ou si sa sortie est restée inexploitable
      // (D-16) ; une fois une sortie exploitable payée, une erreur de persistance garde l'unité.
      const isMalformed = error instanceof MalformedModelOutputError;
      const unitReleased = providerResponses === 0 || isMalformed;
      const unitStillHeld = unitReleased ? !(await this.tryRelease(orgId, period)) : true;
      this.logResult(context, this.outcomeOf(error), { ...NO_FIGURES, providerResponses, unitConsumed: unitStillHeld });
      throw this.toHttpError(error);
    }
  }

  // Langue de rédaction : defaultLocale de l'organisation (I18N-01), seule donnée ajoutée au prompt (T-06-154).
  private async orgLocale(orgId: string): Promise<"fr" | "en"> {
    const org = await forOrg(orgId).organization.findUnique({ where: { id: orgId }, select: { defaultLocale: true } });
    return toApiLocale(org?.defaultLocale);
  }

  // Un échec du remboursement (base indisponible) ne doit ni remplacer l'erreur d'origine ni empêcher le journal :
  // il est journalisé, et la génération rapporte alors l'unité comme gardée.
  private async tryRelease(orgId: string, period: string): Promise<boolean> {
    try {
      await this.usage.release(orgId, "AI", period);
      return true;
    } catch (releaseError: unknown) {
      this.logger.error({ event: "ai.generate.release_failed", orgId, period, error: String(releaseError) });
      return false;
    }
  }

  // Refus avant toute réservation et tout appel : instance non configurée, IA coupée pour l'org, quota atteint.
  private async admit(context: GenerationContext, aiConfigured: boolean): Promise<string> {
    if (!aiConfigured) {
      this.logResult(context, "not_configured", NO_FIGURES);
      throw new ServiceUnavailableException({
        code: ACCOUNT_ERROR_CODE.AI_NOT_CONFIGURED,
        message: UNAVAILABLE_MESSAGE,
        i18nKey: "ai.unavailable",
      });
    }
    try {
      // D-26 : IA coupée pour l'org -> 403 avant tout appel au fournisseur.
      await this.orgAi.assertEnabled(context.orgId);
    } catch (error: unknown) {
      this.logResult(context, error instanceof ForbiddenException ? "disabled" : "error", NO_FIGURES);
      throw error;
    }
    try {
      // D-08 : une unité de quota par génération, réservée atomiquement avant l'appel (429 au-delà).
      return await this.usage.reserve(context.orgId, "AI");
    } catch (error: unknown) {
      this.logResult(context, error instanceof QuotaExceededException ? "quota" : "error", NO_FIGURES);
      throw error;
    }
  }

  private outcomeOf(error: unknown): GenerationOutcome {
    if (error instanceof MalformedModelOutputError) return "malformed_final";
    if (error instanceof AiUnavailableError || error instanceof AiProviderError) return "provider_error";
    return "error";
  }

  private toHttpError(error: unknown): unknown {
    if (error instanceof MalformedModelOutputError) {
      return new BadGatewayException({
        code: ACCOUNT_ERROR_CODE.MODEL_OUTPUT_MALFORMED,
        message: MALFORMED_OUTPUT_MESSAGE,
        i18nKey: "ai.malformed_output",
      });
    }
    if (error instanceof AiUnavailableError || error instanceof AiProviderError) {
      return new ServiceUnavailableException({
        code: ACCOUNT_ERROR_CODE.AI_PROVIDER_UNAVAILABLE,
        message: UNAVAILABLE_MESSAGE,
        i18nKey: "ai.unavailable",
      });
    }
    return error;
  }

  // Métadonnées seulement : jamais le brief, jamais le texte d'une ligne ni de la sortie du modèle (T-05-35).
  private logResult(context: GenerationContext, outcome: GenerationOutcome, figures: GenerationFigures): void {
    this.logger.log({ event: "ai.generate.result", ...context, outcome, ...figures });
  }
}
