import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { validateWindow, type InvoiceDetailDto, type InvoiceListItemDto } from "@nolvi/shared";
import type { McpPrincipal } from "../mcp-principal";
import type { McpI18n, McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, McpToolError, READ_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { MCP_PAGE_SIZE, paginate } from "../tool-output";

// Outils de lecture des factures et du temps facturable. L'org vient du principal uniquement (D-03).
// Les gardes du contrôleur web sont reproduites ici : les services ne les portent pas.

const UUID_SCHEMA = z.uuid();
const INVALID_DATE_MESSAGE = "errors.invalid_date";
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

// 07-06 : les drapeaux de pré-validation et de routage public sont faits pour le web ; la surface MCP reste figée.
// v1.4 P2 (D-21) : le plan et le statut de remboursement sont réservés à l'interface, jamais lus par un assistant.
const WEB_ONLY_FIELDS = ["transmissionRulesApply", "dueDateRequired", "publicRoutingMode", "refundPlan", "creditNoteRefund"] as const;
const WEB_ONLY_DETAIL_FIELDS: ReadonlySet<string> = new Set(WEB_ONLY_FIELDS);

function withoutTransmissionFlags(detail: InvoiceDetailDto): Omit<InvoiceDetailDto, (typeof WEB_ONLY_FIELDS)[number]> {
  return Object.fromEntries(Object.entries(detail).filter(([key]) => !WEB_ONLY_DETAIL_FIELDS.has(key))) as Omit<
    InvoiceDetailDto,
    (typeof WEB_ONLY_FIELDS)[number]
  >;
}

export function registerInvoiceReadTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal, i18n: McpI18n): void {
  server.registerTool(
    "list_invoices",
    {
      title: i18n.t("tools.list_invoices.display_title"),
      description: i18n.t("tools.list_invoices.description", { pageSize: MCP_PAGE_SIZE }),
      inputSchema: z.object({
        page: z.number().int().min(1).optional().describe(i18n.t("inputs.page")),
        projectId: z.string().optional().describe(i18n.t("tools.list_invoices.project_id")),
        overdueOnly: z.boolean().optional().describe(i18n.t("tools.list_invoices.overdue_only")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ page, projectId, overdueOnly }) =>
      runTool(i18n, principal, "list_invoices", async () => {
        if (projectId !== undefined) assertUuid(projectId);
        const invoices = await ctx.invoicesRead.list(principal.orgId, { projectId, overdueOnly });
        return paginate(invoices.map(withoutTransmission), page ?? 1);
      }),
  );

  server.registerTool(
    "get_invoice",
    {
      title: i18n.t("tools.get_invoice.display_title"),
      description: i18n.t("tools.get_invoice.description"),
      inputSchema: z.object({
        invoiceId: z.string().describe(i18n.t("inputs.invoice_id")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ invoiceId }) =>
      runTool(i18n, principal, "get_invoice", async () => {
        assertUuid(invoiceId);
        const invoice = await ctx.invoicesRead.getDetail(principal.orgId, invoiceId);
        if (!invoice) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
        return withoutTransmissionFlags(invoice);
      }),
  );

  server.registerTool(
    "list_billable_time",
    {
      title: i18n.t("tools.list_billable_time.display_title"),
      description:
        i18n.t("tools.list_billable_time.description"),
      inputSchema: z.object({
        projectId: z.string().describe(i18n.t("inputs.project_id")),
        from: z.string().optional().describe(i18n.t("inputs.date_from")),
        to: z.string().optional().describe(i18n.t("inputs.date_to")),
      }),
      annotations: READ_TOOL_ANNOTATIONS,
    },
    ({ projectId, from, to }) =>
      runTool(i18n, principal, "list_billable_time", async () => {
        assertUuid(projectId);
        assertYmd(from);
        assertYmd(to);
        return ctx.invoicesRead.listBillableTime(principal.orgId, { projectId, from, to });
      }),
  );
}
