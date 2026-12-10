import { HttpException } from "@nestjs/common";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { flagOffGridLines, sectionsToProseMirror } from "@nolvi/ai";
import { ACCOUNT_ERROR_CODE, QUOTE_LINE_MAX_AMOUNT, formatResetDate, type ProposalDto, type QuoteLineInput } from "@nolvi/shared";
import { CreateProposalDto } from "../../proposals/dto/create-proposal.dto";
import { GenerateProposalDto } from "../../proposals/dto/generate-proposal.dto";
import { QuoteLineDto } from "../../proposals/dto/quote-line.dto";
import { UpdateProposalDto } from "../../proposals/dto/update-proposal.dto";
import type { McpPrincipal } from "../mcp-principal";
import type { McpI18n, McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, GENERATE_TOOL_ANNOTATIONS, McpToolError, WRITE_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { validateDto } from "../validate-dto";
import { assertUuid } from "./read-invoices";

// Outils d'écriture des propositions (MCP-02, D-06 à D-11) : brouillons seulement. L'org vient du principal
// uniquement (D-03) ; les clés étrangères ou de statut envoyées par l'assistant sont retirées par zod puis par la
// liste blanche des DTO.

// Clés du catalogue mcp.json : les messages sont rendus dans la langue de l'organisation (I18N-01).
export const NOT_A_DRAFT_KEY = "errors.not_a_draft";
const NOTHING_TO_UPDATE_KEY = "errors.nothing_to_update";
const MALFORMED_OUTPUT_KEY = "errors.model_output_malformed";
export const DRAFT_CREATED_KEY = "messages.draft_created";
export const DRAFT_UPDATED_KEY = "messages.draft_updated";

const MAX_SECTIONS = 30;
const MAX_PARAGRAPHS = 50;
const MAX_BULLETS = 50;
const MAX_LINES = 200;
const MAX_LISTED_DESCRIPTION_CHARS = 80;

const sectionSchema = (i18n: McpI18n) =>
  z.object({
    heading: z.string().max(200).describe(i18n.t("shapes.section.heading")),
    paragraphs: z.array(z.string().max(5000)).max(MAX_PARAGRAPHS).optional().describe(i18n.t("shapes.section.paragraphs")),
    bullets: z.array(z.string().max(1000)).max(MAX_BULLETS).optional().describe(i18n.t("shapes.section.bullets")),
  });

const lineSchema = (i18n: McpI18n) =>
  z.object({
    pricingItemId: z.string().optional().describe(i18n.t("shapes.quote_line.pricing_item_id")),
    description: z.string().optional().describe(i18n.t("shapes.quote_line.description")),
    quantity: z.number().max(QUOTE_LINE_MAX_AMOUNT).describe(i18n.t("shapes.quote_line.quantity")),
    unitPrice: z.number().max(QUOTE_LINE_MAX_AMOUNT).optional().describe(i18n.t("shapes.quote_line.unit_price")),
    vatRate: z.number().optional().describe(i18n.t("shapes.quote_line.vat_rate")),
  });

type SectionInput = z.infer<ReturnType<typeof sectionSchema>>;
type LineInput = z.infer<ReturnType<typeof lineSchema>>;

const sectionsField = (i18n: McpI18n) =>
  z.array(sectionSchema(i18n)).max(MAX_SECTIONS).describe(i18n.t("tools.create_proposal_draft.sections"));
const linesField = (i18n: McpI18n) => z.array(lineSchema(i18n)).max(MAX_LINES);

export function toBodyJson(sections: SectionInput[]): unknown {
  return sectionsToProseMirror(
    sections.map((section) => ({
      heading: section.heading,
      paragraphs: section.paragraphs ?? [],
      bullets: section.bullets ?? [],
    })),
  );
}

// Lignes de l'assistant -> lignes de devis validées par le DTO de l'UI. Un article de la grille impose son nom et
// son prix ; toute ligne hors grille est marquée « à vérifier » (D-07), la règle web « nouveau prix = vérifié »
// ne s'appliquant pas ici.
export async function buildQuoteLines(ctx: McpToolContext, orgId: string, inputs: LineInput[]): Promise<QuoteLineInput[]> {
  const pricing = await ctx.proposals.listPricingItems(orgId);
  const gridById = new Map(pricing.map((item) => [item.id, item]));

  // Les références de grille sont résolues AVANT de lancer la moindre validation asynchrone : un throw synchrone au
  // milieu d'un map laisserait les promesses déjà créées sans écouteur, et un rejet orphelin (ligne invalide) ferait
  // tomber le processus (unhandledRejection).
  const resolved = inputs.map((line) => {
    const gridItem = line.pricingItemId === undefined ? undefined : gridById.get(line.pricingItemId);
    if (line.pricingItemId !== undefined && !gridItem) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
    return { line, gridItem };
  });
  const validated = await Promise.all(
    resolved.map(({ line, gridItem }, index) =>
      validateDto(
        QuoteLineDto,
        {
          description: gridItem ? gridItem.name : line.description,
          quantity: line.quantity,
          unitPrice: gridItem ? Number(gridItem.unitPrice) : line.unitPrice,
          vatRate: line.vatRate,
          position: index,
        },
        `lines.${index}`,
      ),
    ),
  );
  return flagOffGridLines(
    validated.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      position: line.position,
      vatRate: line.vatRate,
    })),
    pricing.map((item) => ({ name: item.name, unitPrice: item.unitPrice })),
  );
}

// D-07 : la réponse nomme les lignes hors grille pour que l'utilisateur sache quoi relire.
export function offGridNotice(
  lines: readonly { description: string; needsReview: boolean }[],
  i18n: McpI18n,
): string | undefined {
  const offGrid = lines.filter((line) => line.needsReview);
  if (offGrid.length === 0) return undefined;
  const descriptions = offGrid.map((line) => line.description.slice(0, MAX_LISTED_DESCRIPTION_CHARS)).join(", ");
  return i18n.t("messages.off_grid_notice", { count: String(offGrid.length), descriptions });
}

export interface DraftProposalResult {
  message: string;
  offGridNotice?: string;
  proposalId: string;
  title: string;
  status: string;
  grandTotal: string;
  lines: Array<{ description: string; quantity: string; unitPrice: string; vatRate: string; needsReview: boolean }>;
}

export function toDraftResult(proposal: ProposalDto, messageKey: string, i18n: McpI18n): DraftProposalResult {
  const lines = proposal.lines.map(({ description, quantity, unitPrice, vatRate, needsReview }) => ({
    description,
    quantity,
    unitPrice,
    vatRate,
    needsReview,
  }));
  const notice = offGridNotice(lines, i18n);
  return {
    message: i18n.t(messageKey),
    ...(notice ? { offGridNotice: notice } : {}),
    proposalId: proposal.id,
    title: proposal.title,
    status: proposal.status,
    grandTotal: proposal.grandTotal,
    lines,
  };
}

const targetOf = (result: DraftProposalResult): string => result.proposalId;

interface GenerationErrorBody {
  code?: string;
  used?: unknown;
  limit?: unknown;
  resetAt?: unknown;
}

// Corps de quota exploitable : deux nombres finis et une date lisible (06 IN-07). Sinon le message dirait
// « Invalid Date » ou « undefined » à l'assistant.
function isUsableQuotaBody(used: unknown, limit: unknown, resetAt: unknown): resetAt is string {
  return Number.isFinite(used) && Number.isFinite(limit) && typeof resetAt === "string" && !Number.isNaN(Date.parse(resetAt));
}

// Erreurs de AiGenerationService -> messages de l'UI-SPEC. Chaque refus tombe avant que le brief ne sorte de Nolvi ;
// un fournisseur indisponible ou toute autre erreur retombe sur le message générique de runTool.
// Exportée pour sa spec.
export function toGenerationError(error: unknown, i18n: McpI18n): unknown {
  if (!(error instanceof HttpException)) return error;
  const body = error.getResponse();
  const { code, used, limit, resetAt }: GenerationErrorBody = typeof body === "object" && body !== null ? body : {};
  const fallback = i18n.t("errors.generation_fallback");
  switch (code) {
    case ACCOUNT_ERROR_CODE.AI_DISABLED_FOR_ORG:
      return new McpToolError("errors.ai_disabled", undefined, { fallback });
    case ACCOUNT_ERROR_CODE.AI_NOT_CONFIGURED:
      return new McpToolError("errors.ai_not_configured", undefined, { fallback });
    case ACCOUNT_ERROR_CODE.QUOTA_EXCEEDED:
      if (!isUsableQuotaBody(used, limit, resetAt)) return error;
      return new McpToolError("errors.quota_exceeded", undefined, {
        used: String(used),
        limit: String(limit),
        resetDate: formatResetDate(resetAt, i18n.locale),
        fallback,
      });
    case ACCOUNT_ERROR_CODE.MODEL_OUTPUT_MALFORMED:
      return new McpToolError(MALFORMED_OUTPUT_KEY);
    default:
      return error;
  }
}

export function registerProposalWriteTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal, i18n: McpI18n): void {
  server.registerTool(
    "create_proposal_draft",
    {
      title: i18n.t("tools.create_proposal_draft.display_title"),
      description:
        i18n.t("tools.create_proposal_draft.description"),
      inputSchema: z.object({
        dealId: z.string().describe(i18n.t("inputs.deal_id")),
        title: z.string().describe(i18n.t("tools.create_proposal_draft.title")),
        sections: sectionsField(i18n),
        lines: linesField(i18n).describe(i18n.t("tools.create_proposal_draft.lines")),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ dealId, title, sections, lines }) =>
      runTool(
        i18n,
        principal,
        "create_proposal_draft",
        async () => {
          const input = await validateDto(CreateProposalDto, { dealId, title, bodyJson: toBodyJson(sections) });
          const quoteLines = await buildQuoteLines(ctx, principal.orgId, lines);
          const proposal = await ctx.proposals.createProposal(principal.orgId, {
            dealId: input.dealId,
            title: input.title,
            bodyJson: input.bodyJson,
            lines: quoteLines,
          });
          return toDraftResult(proposal, DRAFT_CREATED_KEY, i18n);
        },
        { write: true, audit: ctx.audit, targetOf },
      ),
  );

  server.registerTool(
    "generate_proposal_draft",
    {
      title: i18n.t("tools.generate_proposal_draft.display_title"),
      description:
        i18n.t("tools.generate_proposal_draft.description"),
      inputSchema: z.object({
        dealId: z.string().describe(i18n.t("inputs.deal_id")),
        brief: z.string().describe(i18n.t("tools.generate_proposal_draft.brief")),
      }),
      annotations: GENERATE_TOOL_ANNOTATIONS,
    },
    ({ dealId, brief }) =>
      runTool(
        i18n,
        principal,
        "generate_proposal_draft",
        async () => {
          const input = await validateDto(GenerateProposalDto, { dealId, brief });
          // Deal vérifié avant l'appel payant : un identifiant étranger ne coûte ni quota ni appel au modèle.
          // La génération ne lit aucun modèle de proposition : l'outil n'en propose pas (05 IN-04).
          if (!(await ctx.crm.getDeal(principal.orgId, input.dealId))) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
          try {
            return toDraftResult(await ctx.aiGeneration.generate(principal.orgId, input, "mcp"), DRAFT_CREATED_KEY, i18n);
          } catch (error) {
            throw toGenerationError(error, i18n);
          }
        },
        { write: true, audit: ctx.audit, targetOf },
      ),
  );

  server.registerTool(
    "update_proposal_draft",
    {
      title: i18n.t("tools.update_proposal_draft.display_title"),
      description:
        i18n.t("tools.update_proposal_draft.description"),
      inputSchema: z.object({
        proposalId: z.string().describe(i18n.t("inputs.proposal_id")),
        title: z.string().optional().describe(i18n.t("tools.update_proposal_draft.title")),
        sections: sectionsField(i18n).optional().describe(i18n.t("tools.update_proposal_draft.sections")),
        lines: linesField(i18n).optional().describe(i18n.t("tools.update_proposal_draft.lines")),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ proposalId, title, sections, lines }) =>
      runTool(
        i18n,
        principal,
        "update_proposal_draft",
        async () => {
          assertUuid(proposalId);
          if (title === undefined && sections === undefined && lines === undefined) {
            throw new McpToolError(NOTHING_TO_UPDATE_KEY, "VALIDATION_ERROR");
          }
          const patch = await validateDto(UpdateProposalDto, {
            title,
            bodyJson: sections === undefined ? undefined : toBodyJson(sections),
          });
          const quoteLines = lines === undefined ? undefined : await buildQuoteLines(ctx, principal.orgId, lines);
          const updated = await ctx.proposals.updateDraftContent(principal.orgId, proposalId, {
            title: patch.title,
            bodyJson: patch.bodyJson,
            lines: quoteLines,
          });
          if (updated === "not_found") throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
          if (updated === "not_draft") throw new McpToolError(NOT_A_DRAFT_KEY);
          return toDraftResult(updated, DRAFT_UPDATED_KEY, i18n);
        },
        { write: true, audit: ctx.audit, targetOf },
      ),
  );
}
