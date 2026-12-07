import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { InvoiceSource, MAX_DEPOSIT_REFS, TIMER_ERROR_KEYS, type InvoiceDto } from "@nolvi/shared";
import { CreateInvoiceDto } from "../../invoices/dto/create-invoice.dto";
import { UpdateInvoiceDto } from "../../invoices/dto/update-invoice.dto";
import { CreateTimeEntryDto } from "../../time-entries/dto/create-time-entry.dto";
import type { McpPrincipal } from "../mcp-principal";
import type { McpI18n, McpToolContext } from "../mcp-tool-context";
import {
  MCP_NOT_FOUND_MESSAGE,
  MCP_READ_ONLY_MESSAGE,
  McpToolError,
  WRITE_TOOL_ANNOTATIONS,
  domainRefusalKey,
  runTool,
} from "../run-tool";
import { validateDto } from "../validate-dto";
import { assertUuid } from "./read-invoices";
import { DRAFT_CREATED_KEY, DRAFT_UPDATED_KEY, NOT_A_DRAFT_KEY } from "./write-proposals";

// Outils d'écriture du temps et des factures (MCP-02, D-08 à D-10) : exactement les services et les DTO de l'UI,
// aucune règle recopiée. Une saisie reste à approuver, une facture reste un brouillon que l'utilisateur émet
// lui-même dans Nolvi. L'org et l'utilisateur viennent du principal uniquement (D-03).

// Clés du catalogue mcp.json (messages rendus dans la langue de l'organisation) et clé de domaine du refus « facture
// émise » : les refus des services sont reconnus par leur clé i18nKey, jamais par leur texte.
const TIME_SAVED_KEY = "messages.time_saved";
const TIME_REFUSED_KEY = "messages.time_refused";
const INVOICE_IMMUTABLE_DOMAIN_KEY = "domain.invoicing.immutable";
const MAX_FREE_LINES = 200;
const MAX_TIME_ENTRIES = 500;
const MAX_LINE_VAT_RATES = 500;

const amountText = z.union([z.string(), z.number()]);

const freeLineSchema = (i18n: McpI18n) =>
  z.object({
    description: z.string().describe(i18n.t("shapes.free_line.description")),
    quantity: amountText.describe(i18n.t("shapes.free_line.quantity")),
    unitPrice: amountText.describe(i18n.t("shapes.free_line.unit_price")),
    vatRate: z.number().describe(i18n.t("shapes.free_line.vat_rate")),
  });
const depositRefSchema = (i18n: McpI18n) =>
  z.object({
    kind: z.string().describe(i18n.t("shapes.deposit_ref.kind")),
    id: z.string().describe(i18n.t("shapes.deposit_ref.id")),
  });

type FreeLineInput = z.infer<ReturnType<typeof freeLineSchema>>;

// Lignes libres : la provenance et la position sont posées par le serveur, jamais par l'assistant.
function toFreeLines(lines: FreeLineInput[] | undefined): unknown[] | undefined {
  return lines?.map((line, position) => ({
    sourceType: InvoiceSource.FREE,
    description: line.description,
    quantity: String(line.quantity),
    unitPrice: String(line.unitPrice),
    vatRate: line.vatRate,
    position,
  }));
}

// Un outil d'écriture n'est jamais joué sans utilisateur : runTool refuse déjà une clé sans utilisateur (rôle lecteur).
function requireUserId(principal: McpPrincipal): string {
  if (principal.userId === null) throw new McpToolError(MCP_READ_ONLY_MESSAGE, "REFUSED_ROLE");
  return principal.userId;
}

function toInvoiceResult(invoice: InvoiceDto, messageKey: string, i18n: McpI18n) {
  return {
    message: i18n.t(messageKey),
    invoiceId: invoice.id,
    status: invoice.status,
    projectId: invoice.projectId,
    clientOrgId: invoice.clientOrgId,
    dueDate: invoice.dueDate,
    lines: invoice.lines.map(({ sourceType, description, quantity, unitPrice, vatRate }) => ({
      sourceType,
      description,
      quantity,
      unitPrice,
      vatRate,
    })),
  };
}

type InvoiceResult = ReturnType<typeof toInvoiceResult>;
const invoiceTarget = (result: InvoiceResult): string => result.invoiceId;

export function registerTimeInvoiceWriteTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal, i18n: McpI18n): void {
  server.registerTool(
    "log_time",
    {
      title: i18n.t("tools.log_time.display_title"),
      description: i18n.t("tools.log_time.description"),
      inputSchema: z.object({
        projectId: z.string().describe(i18n.t("inputs.project_id")),
        date: z.string().describe(i18n.t("tools.log_time.date")),
        durationMinutes: z.number().describe(i18n.t("tools.log_time.duration_minutes")),
        description: z.string().describe(i18n.t("tools.log_time.what_done")),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ projectId, date, durationMinutes, description }) =>
      runTool(
        i18n,
        principal,
        "log_time",
        async () => {
          const userId = requireUserId(principal);
          const input = await validateDto(CreateTimeEntryDto, { projectId, date, durationMinutes, description });
          try {
            const entry = await ctx.timetrack.createTimeEntry(principal.orgId, userId, input);
            return {
              message: i18n.t(TIME_SAVED_KEY),
              timeEntryId: entry.id,
              projectId: entry.projectId,
              date: entry.date,
              durationMinutes: entry.durationMinutes,
              status: entry.status,
            };
          } catch (error) {
            // Projet clos : la règle est celle de l'UI, seul le texte est celui de l'UI-SPEC pour l'assistant.
            if (error instanceof BadRequestException && domainRefusalKey(error) === TIMER_ERROR_KEYS.PROJECT_NOT_ACTIVE) {
              throw new McpToolError(TIME_REFUSED_KEY);
            }
            throw error;
          }
        },
        { write: true, audit: ctx.audit, targetOf: (result) => result.timeEntryId },
      ),
  );

  server.registerTool(
    "create_invoice_draft",
    {
      title: i18n.t("tools.create_invoice_draft.display_title"),
      description:
        i18n.t("tools.create_invoice_draft.description"),
      inputSchema: z.object({
        projectId: z.string().optional().describe(i18n.t("tools.create_invoice_draft.project_id")),
        clientOrgId: z.string().optional().describe(i18n.t("tools.create_invoice_draft.client_org_id")),
        dueDate: z.string().optional().describe(i18n.t("tools.create_invoice_draft.due_date")),
        budgetLines: z.boolean().optional().describe(i18n.t("tools.create_invoice_draft.budget_lines")),
        timeEntryIds: z
          .array(z.string())
          .max(MAX_TIME_ENTRIES)
          .optional()
          .describe(i18n.t("tools.create_invoice_draft.time_entry_ids")),
        freeLines: z.array(freeLineSchema(i18n)).max(MAX_FREE_LINES).optional().describe(i18n.t("tools.create_invoice_draft.free_lines")),
        depositRefs: z
          .array(depositRefSchema(i18n))
          .max(MAX_DEPOSIT_REFS)
          .optional()
          .describe(i18n.t("tools.create_invoice_draft.deposit_refs")),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ projectId, clientOrgId, dueDate, budgetLines, timeEntryIds, freeLines, depositRefs }) =>
      runTool(
        i18n,
        principal,
        "create_invoice_draft",
        async () => {
          const userId = requireUserId(principal);
          const dto = await validateDto(CreateInvoiceDto, {
            projectId,
            clientOrgId,
            dueDate,
            budgetLines,
            timeEntryIds,
            freeLines: toFreeLines(freeLines),
            depositRefs,
          });
          // Même séquence que InvoicesController.create : le client doit appartenir à l'org, puis le service du domaine.
          await ctx.invoiceLegalGuard.assertClientInOrg(principal.orgId, dto.clientOrgId);
          return toInvoiceResult(await ctx.invoicing.createDraft(principal.orgId, userId, dto), DRAFT_CREATED_KEY, i18n);
        },
        { write: true, audit: ctx.audit, targetOf: invoiceTarget },
      ),
  );

  server.registerTool(
    "update_invoice_draft",
    {
      title: i18n.t("tools.update_invoice_draft.display_title"),
      description:
        i18n.t("tools.update_invoice_draft.description"),
      inputSchema: z.object({
        invoiceId: z.string().describe(i18n.t("inputs.invoice_id")),
        dueDate: z.string().optional().describe(i18n.t("tools.update_invoice_draft.due_date")),
        clientOrgId: z.string().optional().describe(i18n.t("tools.update_invoice_draft.client_org_id")),
        freeLines: z
          .array(freeLineSchema(i18n))
          .max(MAX_FREE_LINES)
          .optional()
          .describe(i18n.t("tools.update_invoice_draft.free_lines")),
        lineVatRates: z
          .array(
            z.object({
              lineId: z.string().describe(i18n.t("tools.update_invoice_draft.line_id")),
              vatRate: z.number().describe(i18n.t("tools.update_invoice_draft.line_vat_rate")),
            }),
          )
          .max(MAX_LINE_VAT_RATES)
          .optional()
          .describe(i18n.t("tools.update_invoice_draft.line_vat_rates")),
        depositRefs: z
          .array(depositRefSchema(i18n))
          .max(MAX_DEPOSIT_REFS)
          .optional()
          .describe(i18n.t("tools.update_invoice_draft.deposit_refs")),
        operationCategory: z.string().optional().describe(i18n.t("tools.update_invoice_draft.operation_category")),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ invoiceId, dueDate, clientOrgId, freeLines, lineVatRates, depositRefs, operationCategory }) =>
      runTool(
        i18n,
        principal,
        "update_invoice_draft",
        async () => {
          assertUuid(invoiceId);
          const existing = await ctx.invoicesRead.getForOrg(principal.orgId, invoiceId);
          if (!existing) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
          if (existing.status !== "DRAFT") throw new McpToolError(NOT_A_DRAFT_KEY);
          const dto = await validateDto(UpdateInvoiceDto, {
            dueDate,
            clientOrgId,
            freeLines: toFreeLines(freeLines),
            lineVatRates,
            depositRefs,
            operationCategory,
          });
          await ctx.invoiceLegalGuard.assertClientInOrg(principal.orgId, dto.clientOrgId);
          try {
            return toInvoiceResult(await ctx.invoicing.updateDraft(principal.orgId, invoiceId, dto), DRAFT_UPDATED_KEY, i18n);
          } catch (error) {
            // Facture émise entre la lecture et l'écriture : le service refuse sous verrou de ligne.
            if (error instanceof ForbiddenException && domainRefusalKey(error) === INVOICE_IMMUTABLE_DOMAIN_KEY) {
              throw new McpToolError(NOT_A_DRAFT_KEY);
            }
            throw error;
          }
        },
        { write: true, audit: ctx.audit, targetOf: invoiceTarget },
      ),
  );
}
