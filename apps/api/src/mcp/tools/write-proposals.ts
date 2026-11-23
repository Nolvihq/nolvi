import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { flagOffGridLines, sectionsToProseMirror } from "@kessel/ai";
import type { ProposalDto, QuoteLineInput } from "@kessel/shared";
import { CreateProposalDto } from "../../proposals/dto/create-proposal.dto";
import { QuoteLineDto } from "../../proposals/dto/quote-line.dto";
import type { McpPrincipal } from "../mcp-principal";
import type { McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, WRITE_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { validateDto } from "../validate-dto";

// Outils d'écriture des propositions (MCP-02, D-06 à D-11) : brouillons seulement. L'org vient du principal
// uniquement (D-03) ; les clés étrangères ou de statut envoyées par l'assistant sont retirées par zod puis par la
// liste blanche des DTO.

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
  description: z.string().describe("Libellé de la ligne de devis, 500 caractères au plus."),
  quantity: z.number().describe("Quantité, positive ou nulle."),
  unitPrice: z.number().optional().describe("Prix unitaire HT en euros. Obligatoire hors grille, ignoré pour un article de la grille."),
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

  const validated = await Promise.all(
    inputs.map((line, index) => {
      const gridItem = line.pricingItemId === undefined ? undefined : gridById.get(line.pricingItemId);
      if (line.pricingItemId !== undefined && !gridItem) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
      return validateDto(
        QuoteLineDto,
        {
          description: gridItem ? gridItem.name : line.description,
          quantity: line.quantity,
          unitPrice: gridItem ? Number(gridItem.unitPrice) : line.unitPrice,
          vatRate: line.vatRate,
          position: index,
        },
        `lines.${index}`,
      );
    }),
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

export function registerProposalWriteTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal): void {
  server.registerTool(
    "create_proposal_draft",
    {
      description:
        "Enregistre un brouillon de proposition commerciale que vous rédigez vous-même, pour un deal de l'organisation connectée : titre, sections et lignes de devis. Les lignes qui référencent un article de la grille prennent son nom et son prix ; les autres sont marquées « à vérifier » dans Kessel. La proposition reste un brouillon : elle ne peut être ni envoyée ni signée par l'assistant.",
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
}
