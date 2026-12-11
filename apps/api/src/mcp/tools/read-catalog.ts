import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { DealStatus, type DealDto } from "@nolvi/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpI18n, McpToolContext } from "../mcp-tool-context";
import { READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";

// Outils de lecture des deals et de la grille tarifaire : ce qu'il faut pour préparer un brouillon de proposition
// (create_proposal_draft exige un deal, D-06 ; le prix de grille exige la grille, D-07). L'org vient du principal (D-03).

// La liste reste légère : position kanban et identifiant du contact restent dans l'interface.
function toSummary(deal: DealDto) {
  const { id, title, status, amount, clientOrgId, createdAt, updatedAt } = deal;
  return { id, title, status, amount, clientOrgId, createdAt, updatedAt };
}

export function registerCatalogReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal, i18n: McpI18n): void {
  server.registerTool(
    "list_deals",
    {
      title: i18n.t("tools.list_deals.display_title"),
      description: i18n.t("tools.list_deals.description", { pageSize: MCP_PAGE_SIZE }),
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe(i18n.t("inputs.page")),
        status: z.enum(DealStatus).optional().describe(i18n.t("tools.list_deals.status")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page, status }) =>
      runTool(i18n, principal, "list_deals", async () => {
        const deals = await ctx.crm.listDeals(principal.orgId, status);
        return paginate(deals.map(toSummary), page ?? 1);
      }),
  );

  server.registerTool(
    "list_pricing_items",
    {
      title: i18n.t("tools.list_pricing_items.display_title"),
      description: i18n.t("tools.list_pricing_items.description", { pageSize: MCP_PAGE_SIZE }),
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe(i18n.t("inputs.page")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page }) =>
      runTool(i18n, principal, "list_pricing_items", async () => {
        const items = await ctx.proposals.listPricingItems(principal.orgId);
        return paginate(
          items.map(({ id, name, unitPrice, unit }) => ({ id, name, unitPrice, unit })),
          page ?? 1,
        );
      }),
  );
}
