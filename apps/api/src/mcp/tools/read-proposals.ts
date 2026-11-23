import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ProposalDto } from "@kessel/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";

// Outils de lecture des propositions. L'org vient du principal uniquement (D-03).

const UUID_SCHEMA = z.uuid();

// La liste reste légère : corps et lignes ne sont servis que par get_proposal.
function toSummary(proposal: ProposalDto) {
  const { id, dealId, title, status, grandTotal, createdAt, updatedAt } = proposal;
  return { id, dealId, title, status, grandTotal, createdAt, updatedAt };
}

export function registerProposalReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal): void {
  server.registerTool(
    "list_proposals",
    {
      description: `Liste les propositions commerciales de l'organisation connectée, de la plus récente à la plus ancienne, ${MCP_PAGE_SIZE} par page.`,
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe("Numéro de page, à partir de 1. Absent : première page."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page }) =>
      runTool(principal, "list_proposals", async () => {
        const proposals = await ctx.proposals.listProposals(principal.orgId);
        return paginate(proposals.map(toSummary), page ?? 1);
      }),
  );

  server.registerTool(
    "get_proposal",
    {
      description: "Donne le détail d'une proposition de l'organisation connectée : corps, lignes, totaux et TVA.",
      inputSchema: z.object({
        proposalId: z.string().describe("Identifiant de la proposition, tel que renvoyé par list_proposals."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ proposalId }) =>
      runTool(principal, "get_proposal", async () => {
        // Même message pour un identifiant mal formé, inconnu ou d'une autre org (anti-énumération).
        if (!UUID_SCHEMA.safeParse(proposalId).success) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        const proposal = await ctx.proposals.getProposal(principal.orgId, proposalId);
        if (!proposal) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        return proposal;
      }),
  );
}
