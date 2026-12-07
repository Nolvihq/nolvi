import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ProposalDto } from "@nolvi/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpI18n, McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";
import { assertUuid } from "./read-invoices";

// Outils de lecture des propositions. L'org vient du principal uniquement (D-03).

// La liste reste légère : corps et lignes ne sont servis que par get_proposal.
function toSummary(proposal: ProposalDto) {
  const { id, dealId, title, status, grandTotal, createdAt, updatedAt } = proposal;
  return { id, dealId, title, status, grandTotal, createdAt, updatedAt };
}

export function registerProposalReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal, i18n: McpI18n): void {
  server.registerTool(
    "list_proposals",
    {
      title: i18n.t("tools.list_proposals.display_title"),
      description: i18n.t("tools.list_proposals.description", { pageSize: MCP_PAGE_SIZE }),
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe(i18n.t("inputs.page")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page }) =>
      runTool(i18n, principal, "list_proposals", async () => {
        const proposals = await ctx.proposals.listProposals(principal.orgId);
        return paginate(proposals.map(toSummary), page ?? 1);
      }),
  );

  server.registerTool(
    "get_proposal",
    {
      title: i18n.t("tools.get_proposal.display_title"),
      description: i18n.t("tools.get_proposal.description"),
      inputSchema: z.object({
        proposalId: z.string().describe(i18n.t("inputs.proposal_id")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ proposalId }) =>
      runTool(i18n, principal, "get_proposal", async () => {
        // Même message pour un identifiant mal formé, inconnu ou d'une autre org (anti-énumération).
        assertUuid(proposalId);
        const proposal = await ctx.proposals.getProposal(principal.orgId, proposalId);
        if (!proposal) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        return proposal;
      }),
  );
}
