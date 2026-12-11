import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ProjectDto } from "@nolvi/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpI18n, McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";
import { assertUuid } from "./read-invoices";

// Outils de lecture des projets. L'org vient du principal uniquement : aucun schéma d'entrée n'en porte (D-03).

type McpProject = Omit<ProjectDto, "hourlyRate"> & { hourlyRate?: string };

// Le taux horaire est interne à l'agence : seul l'owner le voit (même règle que l'API v1, qui ne le publie jamais).
function forRole(project: ProjectDto, principal: McpPrincipal): McpProject {
  if (principal.role === "owner") return project;
  const { hourlyRate: _hourlyRate, ...rest } = project;
  void _hourlyRate;
  return rest;
}

export function registerProjectReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal, i18n: McpI18n): void {
  server.registerTool(
    "list_projects",
    {
      title: i18n.t("tools.list_projects.display_title"),
      description: i18n.t("tools.list_projects.description", { pageSize: MCP_PAGE_SIZE }),
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe(i18n.t("inputs.page")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page }) =>
      runTool(i18n, principal, "list_projects", async () => {
        const projects = await ctx.projects.listProjects(principal.orgId);
        return paginate(
          projects.map((project) => forRole(project, principal)),
          page ?? 1,
        );
      }),
  );

  server.registerTool(
    "get_project",
    {
      title: i18n.t("tools.get_project.display_title"),
      description: i18n.t("tools.get_project.description"),
      inputSchema: z.object({
        projectId: z.string().describe(i18n.t("inputs.project_id")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ projectId }) =>
      runTool(i18n, principal, "get_project", async () => {
        // Même message pour un identifiant mal formé, inconnu ou d'une autre org (anti-énumération).
        assertUuid(projectId);
        const project = await ctx.projects.getProject(principal.orgId, projectId);
        if (!project) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        return forRole(project, principal);
      }),
  );
}
