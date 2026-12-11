import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { TimeEntryStatus, validateWindow } from "@nolvi/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpI18n, McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";
import { assertUuid } from "./read-invoices";

// Outils de lecture du temps et de la rentabilité. Jamais plus que le rôle de l'utilisateur dans l'UI (D-02) :
// les gardes des contrôleurs web (time-entries, profitability) sont reproduites ici, les services ne les portent pas.

const INVALID_WINDOW_MESSAGE = "errors.invalid_window";
const MAX_USER_ID_LENGTH = 64;

export function registerTimeReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal, i18n: McpI18n): void {
  server.registerTool(
    "list_time_entries",
    {
      title: i18n.t("tools.list_time_entries.display_title"),
      description: i18n.t("tools.list_time_entries.description", { pageSize: MCP_PAGE_SIZE }),
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe(i18n.t("inputs.page")),
        from: z.string().optional().describe(i18n.t("tools.list_time_entries.from")),
        to: z.string().optional().describe(i18n.t("tools.list_time_entries.to")),
        projectId: z.string().optional().describe(i18n.t("tools.list_time_entries.project_id")),
        status: z.enum(TimeEntryStatus).optional().describe(i18n.t("tools.list_time_entries.status")),
        userId: z
          .string()
          .max(MAX_USER_ID_LENGTH)
          .optional()
          .describe(i18n.t("tools.list_time_entries.user_id")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page, from, to, projectId, status, userId }) =>
      runTool(i18n, principal, "list_time_entries", async () => {
        // Lire le temps d'un autre membre est réservé à l'owner (D-10/D-11) ; sinon même message qu'un inconnu.
        if (userId !== undefined && userId !== principal.userId && principal.role !== "owner") {
          throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        }
        if (projectId !== undefined) assertUuid(projectId);
        if ((from !== undefined || to !== undefined) && !validateWindow(from, to).ok) {
          throw new McpToolError(INVALID_WINDOW_MESSAGE);
        }
        const target = userId ?? principal.userId;
        // Clé historique sans utilisateur : aucune saisie ne lui appartient.
        if (target === null) return paginate([], 1);
        const entries = await ctx.timeEntriesRead.list(principal.orgId, { userId: target, from, to, projectId, status });
        return paginate(entries, page ?? 1);
      }),
  );

  server.registerTool(
    "get_profitability",
    {
      title: i18n.t("tools.get_profitability.display_title"),
      description: i18n.t("tools.get_profitability.description", { pageSize: MCP_PAGE_SIZE }),
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe(i18n.t("tools.get_profitability.page")),
        projectId: z.string().optional().describe(i18n.t("tools.get_profitability.project_id")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page, projectId }) =>
      runTool(i18n, principal, "get_profitability", async () => {
        // Marges et coûts internes : owner seul (rôle relu en base par le guard) ; sinon aucun indice de leur existence.
        if (principal.role !== "owner") throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        if (projectId === undefined) {
          return paginate(await ctx.profitabilityRead.listProjects(principal.orgId), page ?? 1);
        }
        assertUuid(projectId);
        const project = await ctx.profitabilityRead.getProject(principal.orgId, projectId);
        if (!project) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        return project;
      }),
  );
}
