import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { TimeEntryStatus, validateWindow } from "@kessel/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";
import { assertUuid } from "./read-invoices";

// Outils de lecture du temps et de la rentabilité. Jamais plus que le rôle de l'utilisateur dans l'UI (D-02) :
// les gardes des contrôleurs web (time-entries, profitability) sont reproduites ici, les services ne les portent pas.

const INVALID_WINDOW_MESSAGE = "Période invalide.";
const MAX_USER_ID_LENGTH = 64;

export function registerTimeReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal): void {
  server.registerTool(
    "list_time_entries",
    {
      description: `Liste les saisies de temps de l'utilisateur connecté, de la plus récente à la plus ancienne, ${MCP_PAGE_SIZE} par page. Seul le propriétaire de l'organisation peut lire celles d'un autre membre. Une période se donne avec from et to ensemble (AAAA-MM-JJ, 12 mois au plus).`,
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe("Numéro de page, à partir de 1. Absent : première page."),
        from: z.string().optional().describe("Première date incluse, format AAAA-MM-JJ. À donner avec to."),
        to: z.string().optional().describe("Dernière date incluse, format AAAA-MM-JJ. À donner avec from."),
        projectId: z.string().optional().describe("Ne garder que les saisies de ce projet."),
        status: z.enum(TimeEntryStatus).optional().describe("Ne garder que ce statut : DRAFT, SUBMITTED, APPROVED, REJECTED."),
        userId: z
          .string()
          .max(MAX_USER_ID_LENGTH)
          .optional()
          .describe("Propriétaire de l'organisation uniquement : identifiant du membre dont lire les saisies."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page, from, to, projectId, status, userId }) =>
      runTool(principal, "list_time_entries", async () => {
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
      description: `Donne la rentabilité des projets de l'organisation connectée (budget, coût, valeur du temps, facturé, marge), ${MCP_PAGE_SIZE} par page, ou celle d'un seul projet. Réservé au propriétaire de l'organisation.`,
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe("Numéro de page, à partir de 1. Ignoré si projectId est donné."),
        projectId: z.string().optional().describe("Identifiant d'un projet. Absent : tous les projets."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page, projectId }) =>
      runTool(principal, "get_profitability", async () => {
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
