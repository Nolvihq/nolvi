import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ProjectDto } from "@kessel/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";

// Outils de lecture des projets. L'org vient du principal uniquement : aucun schéma d'entrée n'en porte (D-03).

type McpProject = Omit<ProjectDto, "hourlyRate"> & { hourlyRate?: string };

// Le taux horaire est interne à l'agence : seul l'owner le voit (même règle que l'API v1, qui ne le publie jamais).
function forRole(project: ProjectDto, principal: McpPrincipal): McpProject {
  if (principal.role === "owner") return project;
  const { hourlyRate: _hourlyRate, ...rest } = project;
  void _hourlyRate;
  return rest;
}

const UUID_SCHEMA = z.uuid();

export function registerProjectReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal): void {
  server.registerTool(
    "list_projects",
    {
      description: `Liste les projets de l'organisation connectée, du plus récent au plus ancien, ${MCP_PAGE_SIZE} par page.`,
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe("Numéro de page, à partir de 1. Absent : première page."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page }) =>
      runTool(principal, "list_projects", async () => {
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
      description: "Donne le détail d'un projet de l'organisation connectée : statut, budget, paiements.",
      inputSchema: z.object({
        projectId: z.string().describe("Identifiant du projet, tel que renvoyé par list_projects."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ projectId }) =>
      runTool(principal, "get_project", async () => {
        // Même message pour un identifiant mal formé, inconnu ou d'une autre org (anti-énumération).
        if (!UUID_SCHEMA.safeParse(projectId).success) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        const project = await ctx.projects.getProject(principal.orgId, projectId);
        if (!project) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        return forRole(project, principal);
      }),
  );
}
