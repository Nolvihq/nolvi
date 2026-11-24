import { HttpException } from "@nestjs/common";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { flagOffGridLines, sectionsToProseMirror } from "@kessel/ai";
import { ACCOUNT_ERROR_CODE, ORG_TIMEZONE, QUOTE_LINE_MAX_AMOUNT, type ProposalDto, type QuoteLineInput } from "@kessel/shared";
import { MALFORMED_OUTPUT_MESSAGE } from "../../ai/ai-generation.service";
import { CreateProposalDto } from "../../proposals/dto/create-proposal.dto";
import { GenerateProposalDto } from "../../proposals/dto/generate-proposal.dto";
import { QuoteLineDto } from "../../proposals/dto/quote-line.dto";
import { UpdateProposalDto } from "../../proposals/dto/update-proposal.dto";
import type { McpPrincipal } from "../mcp-principal";
import type { McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, WRITE_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { validateDto } from "../validate-dto";
import { assertUuid } from "./read-invoices";

// Outils d'écriture des propositions (MCP-02, D-06 à D-11) : brouillons seulement. L'org vient du principal
// uniquement (D-03) ; les clés étrangères ou de statut envoyées par l'assistant sont retirées par zod puis par la
// liste blanche des DTO.

export const NOT_A_DRAFT_MESSAGE =
  "Ce document n'est plus un brouillon : l'assistant ne peut pas le modifier. Modifiez-le dans Kessel.";
const GENERATION_FALLBACK = "Vous pouvez enregistrer un brouillon que vous rédigez vous-même avec create_proposal_draft.";
const NOTHING_TO_UPDATE_MESSAGE = "Aucune modification demandée : fournissez title, sections ou lines.";

export const DRAFT_CREATED_MESSAGE =
  "Brouillon créé. Ouvrez-le dans Kessel pour le relire : l'assistant ne peut ni l'envoyer, ni le signer, ni l'émettre.";

const MAX_SECTIONS = 30;
const MAX_PARAGRAPHS = 50;
const MAX_BULLETS = 50;
const MAX_LINES = 200;
const MAX_LISTED_DESCRIPTION_CHARS = 80;

const sectionSchema = z.object({
  heading: z.string().max(200).describe("Titre de la section."),
  paragraphs: z.array(z.string().max(5000)).max(MAX_PARAGRAPHS).optional().describe("Paragraphes de la section, dans l'ordre."),
  bullets: z.array(z.string().max(1000)).max(MAX_BULLETS).optional().describe("Puces de la section. Absent : aucune."),
});

const lineSchema = z.object({
  pricingItemId: z
    .string()
    .optional()
    .describe(
      "Identifiant d'un article de la grille tarifaire (list_pricing_items). La ligne prend alors le nom et le prix de la grille, quels que soient la description et le prix envoyés.",
    ),
  description: z
    .string()
    .optional()
    .describe("Libellé de la ligne de devis, 500 caractères au plus. Obligatoire hors grille, remplacé par le nom de l'article de la grille sinon."),
  quantity: z.number().max(QUOTE_LINE_MAX_AMOUNT).describe("Quantité, positive ou nulle, 9 999 999 999,99 au plus."),
  unitPrice: z
    .number()
    .max(QUOTE_LINE_MAX_AMOUNT)
    .optional()
    .describe("Prix unitaire HT en euros, 9 999 999 999,99 au plus. Obligatoire hors grille, ignoré pour un article de la grille."),
  vatRate: z.number().optional().describe("Taux de TVA en fraction, entre 0 et 1 (0.2 pour 20 %). Absent : 0.2."),
});

type SectionInput = z.infer<typeof sectionSchema>;
type LineInput = z.infer<typeof lineSchema>;

const sectionsField = z
  .array(sectionSchema)
  .max(MAX_SECTIONS)
  .describe("Corps de la proposition : sections avec titre, paragraphes et puces. Tableau vide : corps vide.");
const linesField = z.array(lineSchema).max(MAX_LINES);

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
export function offGridNotice(lines: readonly { description: string; needsReview: boolean }[]): string | undefined {
  const offGrid = lines.filter((line) => line.needsReview);
  if (offGrid.length === 0) return undefined;
  const descriptions = offGrid.map((line) => line.description.slice(0, MAX_LISTED_DESCRIPTION_CHARS)).join(", ");
  return `${offGrid.length} ligne(s) hors de la grille tarifaire, marquée(s) « à vérifier » dans Kessel : ${descriptions}.`;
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

export function toDraftResult(proposal: ProposalDto, message: string): DraftProposalResult {
  const lines = proposal.lines.map(({ description, quantity, unitPrice, vatRate, needsReview }) => ({
    description,
    quantity,
    unitPrice,
    vatRate,
    needsReview,
  }));
  const notice = offGridNotice(lines);
  return {
    message,
    ...(notice ? { offGridNotice: notice } : {}),
    proposalId: proposal.id,
    title: proposal.title,
    status: proposal.status,
    grandTotal: proposal.grandTotal,
    lines,
  };
}

const targetOf = (result: DraftProposalResult): string => result.proposalId;

// « 1er décembre 2026 », heure de Paris (UI-SPEC : message de quota renvoyé à l'assistant).
function formatResetDate(resetAt: string): string {
  const formatted = new Date(resetAt).toLocaleDateString("fr-FR", {
    timeZone: ORG_TIMEZONE,
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  return formatted.replace(/^1 /, "1er ");
}

interface GenerationErrorBody {
  code?: string;
  used?: number;
  limit?: number;
  resetAt?: string;
}

// Erreurs de AiGenerationService -> messages de l'UI-SPEC. Chaque refus tombe avant que le brief ne sorte de Kessel ;
// un fournisseur indisponible ou toute autre erreur retombe sur le message générique de runTool.
function toGenerationError(error: unknown): unknown {
  if (!(error instanceof HttpException)) return error;
  const body = error.getResponse();
  const { code, used, limit, resetAt }: GenerationErrorBody = typeof body === "object" && body !== null ? body : {};
  switch (code) {
    case ACCOUNT_ERROR_CODE.AI_DISABLED_FOR_ORG:
      return new McpToolError(`L'IA de Kessel est désactivée pour cette organisation. ${GENERATION_FALLBACK}`);
    case ACCOUNT_ERROR_CODE.AI_NOT_CONFIGURED:
      return new McpToolError(`L'IA de Kessel n'est pas configurée sur cette instance. ${GENERATION_FALLBACK}`);
    case ACCOUNT_ERROR_CODE.QUOTA_EXCEEDED:
      return new McpToolError(
        `Le quota de générations IA du mois est atteint (${used}/${limit}), remis à zéro le ${formatResetDate(String(resetAt))}. ${GENERATION_FALLBACK}`,
      );
    case ACCOUNT_ERROR_CODE.MODEL_OUTPUT_MALFORMED:
      return new McpToolError(MALFORMED_OUTPUT_MESSAGE);
    default:
      return error;
  }
}

export function registerProposalWriteTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal): void {
  server.registerTool(
    "create_proposal_draft",
    {
      description:
        "Enregistre un brouillon de proposition commerciale que vous rédigez vous-même, pour un deal de l'organisation connectée : titre, sections et lignes de devis. Les lignes qui référencent un article de la grille prennent son nom et son prix ; les autres sont marquées « à vérifier » dans Kessel. La proposition reste un brouillon que l'utilisateur relit dans Kessel.",
      inputSchema: z.object({
        dealId: z.string().describe("Identifiant du deal, tel que renvoyé par list_deals."),
        title: z.string().describe("Titre de la proposition, 200 caractères au plus."),
        sections: sectionsField,
        lines: linesField.describe("Lignes de devis, dans l'ordre. Tableau vide : proposition sans ligne."),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ dealId, title, sections, lines }) =>
      runTool(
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
          return toDraftResult(proposal, DRAFT_CREATED_MESSAGE);
        },
        { write: true, audit: ctx.audit, targetOf },
      ),
  );

  server.registerTool(
    "generate_proposal_draft",
    {
      description:
        "Fait rédiger par l'IA de Kessel un brouillon de proposition à partir d'un brief, pour un deal de l'organisation connectée. Consomme une unité du quota mensuel d'IA de l'organisation. Si l'IA est coupée, non configurée ou le quota atteint, utilisez create_proposal_draft. La proposition reste un brouillon.",
      inputSchema: z.object({
        dealId: z.string().describe("Identifiant du deal, tel que renvoyé par list_deals."),
        brief: z.string().describe("Brief du client, en texte libre, 20 000 caractères au plus."),
        templateId: z.string().optional().describe("Identifiant d'un modèle de proposition de l'organisation. Absent : aucun modèle."),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ dealId, brief, templateId }) =>
      runTool(
        principal,
        "generate_proposal_draft",
        async () => {
          const input = await validateDto(GenerateProposalDto, { dealId, brief, templateId });
          // Deal et modèle vérifiés avant l'appel payant : un identifiant étranger ne coûte ni quota ni appel au modèle.
          if (!(await ctx.crm.getDeal(principal.orgId, input.dealId))) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
          if (input.templateId && !(await ctx.proposals.getTemplate(principal.orgId, input.templateId))) {
            throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
          }
          try {
            return toDraftResult(await ctx.aiGeneration.generate(principal.orgId, input, "mcp"), DRAFT_CREATED_MESSAGE);
          } catch (error) {
            throw toGenerationError(error);
          }
        },
        { write: true, audit: ctx.audit, targetOf },
      ),
  );

  server.registerTool(
    "update_proposal_draft",
    {
      description:
        "Modifie une proposition de l'organisation connectée tant qu'elle est un brouillon : titre, sections et lignes (les lignes fournies remplacent toutes les lignes existantes). Une proposition qui n'est plus un brouillon est refusée. Les lignes hors grille tarifaire sont marquées « à vérifier » dans Kessel.",
      inputSchema: z.object({
        proposalId: z.string().describe("Identifiant de la proposition, tel que renvoyé par list_proposals."),
        title: z.string().optional().describe("Nouveau titre, 200 caractères au plus. Absent : inchangé."),
        sections: sectionsField.optional().describe("Nouveau corps, remplace le corps existant. Absent : inchangé."),
        lines: linesField.optional().describe("Nouvelles lignes de devis, remplacent toutes les lignes existantes. Absent : inchangées."),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ proposalId, title, sections, lines }) =>
      runTool(
        principal,
        "update_proposal_draft",
        async () => {
          assertUuid(proposalId);
          if (title === undefined && sections === undefined && lines === undefined) {
            throw new McpToolError(NOTHING_TO_UPDATE_MESSAGE, "VALIDATION_ERROR");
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
          if (updated === "not_draft") throw new McpToolError(NOT_A_DRAFT_MESSAGE);
          return toDraftResult(updated, "Brouillon mis à jour. Ouvrez-le dans Kessel pour le relire.");
        },
        { write: true, audit: ctx.audit, targetOf },
      ),
  );
}
