import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { DealStatus, type DealDto } from "@kessel/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpToolContext } from "../mcp-tool-context";
import { READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";

// Outils de lecture des deals et de la grille tarifaire : ce qu'il faut pour préparer un brouillon de proposition
// (create_proposal_draft exige un deal, D-06 ; le prix de grille exige la grille, D-07). L'org vient du principal (D-03).

// La liste reste légère : position kanban et identifiant du contact restent dans l'interface.
function toSummary(deal: DealDto) {
  const { id, title, status, amount, clientOrgId, createdAt, updatedAt } = deal;
  return { id, title, status, amount, clientOrgId, createdAt, updatedAt };
}

export function registerCatalogReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal): void {
  server.registerTool(
    "list_deals",
    {
      description: `Liste les deals (opportunités commerciales) de l'organisation connectée, du plus récent au plus ancien, ${MCP_PAGE_SIZE} par page. L'identifiant d'un deal est requis pour créer un brouillon de proposition.`,
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe("Numéro de page, à partir de 1. Absent : première page."),
        status: z.enum(DealStatus).optional().describe("Ne garder que ce statut : LEAD, PROPOSAL_SENT, WON, LOST."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page, status }) =>
      runTool(principal, "list_deals", async () => {
        const deals = await ctx.crm.listDeals(principal.orgId, status);
        return paginate(deals.map(toSummary), page ?? 1);
      }),
  );

  server.registerTool(
    "list_pricing_items",
    {
      description: `Liste la grille tarifaire de l'organisation connectée (nom, prix unitaire HT, unité), ${MCP_PAGE_SIZE} par page. Référencer un article par son identifiant (id) dans create_proposal_draft applique le prix de la grille à la ligne.`,
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe("Numéro de page, à partir de 1. Absent : première page."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page }) =>
      runTool(principal, "list_pricing_items", async () => {
        const items = await ctx.proposals.listPricingItems(principal.orgId);
        return paginate(
          items.map(({ id, name, unitPrice, unit }) => ({ id, name, unitPrice, unit })),
          page ?? 1,
        );
      }),
  );
}
