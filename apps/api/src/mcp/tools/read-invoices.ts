import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { validateWindow, type InvoiceListItemDto } from "@kessel/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";

// Outils de lecture des factures et du temps facturable. L'org vient du principal uniquement (D-03).
// Les gardes du contrôleur web sont reproduites ici : les services ne les portent pas.

const UUID_SCHEMA = z.uuid();
const INVALID_DATE_MESSAGE = "Date invalide : utilisez le format AAAA-MM-JJ.";
const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Identifiant mal formé : même message qu'un élément inconnu ou d'une autre org (anti-énumération).
export function assertUuid(value: string): void {
  if (!UUID_SCHEMA.safeParse(value).success) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
}

// Date calendaire réelle (validateWindow(d, d) rejette 2026-13-45) : évite un cast SQL en erreur.
function assertYmd(value: string | undefined): void {
  if (value === undefined) return;
  if (!YMD_PATTERN.test(value) || !validateWindow(value, value).ok) throw new McpToolError(INVALID_DATE_MESSAGE);
}

// D-13 : le statut de transmission à la PA n'est pas exposé aux assistants, la surface des outils reste figée.
function withoutTransmission(item: InvoiceListItemDto): Omit<InvoiceListItemDto, "transmission"> {
  const copy = { ...item };
  delete copy.transmission;
  return copy;
}

export function registerInvoiceReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal): void {
  server.registerTool(
    "list_invoices",
    {
      description: `Liste les factures de l'organisation connectée, de la plus récente à la plus ancienne, ${MCP_PAGE_SIZE} par page. Filtres : projet, factures en retard.`,
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe("Numéro de page, à partir de 1. Absent : première page."),
        projectId: z.string().optional().describe("Ne garder que les factures de ce projet (identifiant de list_projects)."),
        overdueOnly: z.boolean().optional().describe("Vrai : uniquement les factures émises en retard de paiement."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page, projectId, overdueOnly }) =>
      runTool(principal, "list_invoices", async () => {
        if (projectId !== undefined) assertUuid(projectId);
        const invoices = await ctx.invoicesRead.list(principal.orgId, { projectId, overdueOnly });
        return paginate(invoices.map(withoutTransmission), page ?? 1);
      }),
  );

  server.registerTool(
    "get_invoice",
    {
      description: "Donne le détail d'une facture de l'organisation connectée : lignes, totaux, statut, client, avoir lié.",
      inputSchema: z.object({
        invoiceId: z.string().describe("Identifiant de la facture, tel que renvoyé par list_invoices."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ invoiceId }) =>
      runTool(principal, "get_invoice", async () => {
        assertUuid(invoiceId);
        const invoice = await ctx.invoicesRead.getDetail(principal.orgId, invoiceId);
        if (!invoice) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        return invoice;
      }),
  );

  server.registerTool(
    "list_billable_time",
    {
      description:
        "Liste le temps facturable d'un projet de l'organisation connectée : saisies approuvées, facturables et pas encore facturées, avec le montant HT indicatif. Utile pour préparer une facture.",
      inputSchema: z.object({
        projectId: z.string().describe("Identifiant du projet, tel que renvoyé par list_projects."),
        from: z.string().optional().describe("Première date incluse, format AAAA-MM-JJ."),
        to: z.string().optional().describe("Dernière date incluse, format AAAA-MM-JJ."),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ projectId, from, to }) =>
      runTool(principal, "list_billable_time", async () => {
        assertUuid(projectId);
        assertYmd(from);
        assertYmd(to);
        return ctx.invoicesRead.listBillableTime(principal.orgId, { projectId, from, to });
      }),
  );
}
