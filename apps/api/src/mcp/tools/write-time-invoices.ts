import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { InvoiceSource, TIMER_ERRORS, type InvoiceDto } from "@kessel/shared";
import { CreateInvoiceDto } from "../../invoices/dto/create-invoice.dto";
import { UpdateInvoiceDto } from "../../invoices/dto/update-invoice.dto";
import { CreateTimeEntryDto } from "../../time-entries/dto/create-time-entry.dto";
import type { McpPrincipal } from "../mcp-principal";
import type { McpToolContext } from "../mcp-tool-context";
import { MCP_NOT_FOUND_MESSAGE, MCP_READ_ONLY_MESSAGE, McpToolError, WRITE_TOOL_ANNOTATIONS, runTool } from "../run-tool";
import { validateDto } from "../validate-dto";
import { assertUuid } from "./read-invoices";
import { DRAFT_CREATED_MESSAGE, NOT_A_DRAFT_MESSAGE } from "./write-proposals";

// Outils d'écriture du temps et des factures (MCP-02, D-08 à D-10) : exactement les services et les DTO de l'UI,
// aucune règle recopiée. Une saisie reste à approuver, une facture reste un brouillon que l'utilisateur émet
// lui-même dans Kessel. L'org et l'utilisateur viennent du principal uniquement (D-03).

const TIME_SAVED_MESSAGE = "Saisie enregistrée. Elle doit être approuvée par le propriétaire avant d'être facturable.";
const TIME_REFUSED_MESSAGE = "Saisie refusée : le projet n'est plus actif ou la période est verrouillée.";
const INVOICE_UPDATED_MESSAGE = "Brouillon mis à jour. Ouvrez-le dans Kessel pour le relire.";
const INVOICE_IMMUTABLE_MESSAGE = "Facture émise : immuable.";
const MAX_FREE_LINES = 200;
const MAX_TIME_ENTRIES = 500;
const MAX_DEPOSIT_REFS = 100;
const MAX_LINE_VAT_RATES = 500;

const amountText = z.union([z.string(), z.number()]);

const freeLineSchema = z.object({
  description: z.string().describe("Libellé de la ligne, 2000 caractères au plus."),
  quantity: amountText.describe("Quantité strictement positive, 4 décimales au plus (ex. « 2 » ou « 1.5 »)."),
  unitPrice: amountText.describe("Prix unitaire HT en euros (ex. « 50 » ou « 49.90 »)."),
  vatRate: z.number().describe("Taux de TVA en fraction, entre 0 et 1 (0.2 pour 20 %)."),
});
const depositRefSchema = z.object({
  kind: z.string().describe("INVOICE (facture d'acompte) ou PAYMENT (paiement d'acompte sans facture)."),
  id: z.string().describe("Identifiant de la facture d'acompte ou du paiement."),
});

type FreeLineInput = z.infer<typeof freeLineSchema>;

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

function toInvoiceResult(invoice: InvoiceDto, message: string) {
  return {
    message,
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

export function registerTimeInvoiceWriteTools(server: McpServer, ctx: McpToolContext, principal: McpPrincipal): void {
  server.registerTool(
    "log_time",
    {
      description:
        "Enregistre une saisie de temps de l'utilisateur connecté sur un projet actif de l'organisation. La durée se donne en minutes entières. La saisie doit être approuvée par le propriétaire de l'organisation avant d'être facturable. Aucun chronomètre.",
      inputSchema: z.object({
        projectId: z.string().describe("Identifiant du projet, tel que renvoyé par list_projects."),
        date: z.string().describe("Jour travaillé, format AAAA-MM-JJ."),
        durationMinutes: z.number().describe("Durée en minutes entières, de 1 à 1440."),
        description: z.string().describe("Ce qui a été fait, 2000 caractères au plus."),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ projectId, date, durationMinutes, description }) =>
      runTool(
        principal,
        "log_time",
        async () => {
          const userId = requireUserId(principal);
          const input = await validateDto(CreateTimeEntryDto, { projectId, date, durationMinutes, description });
          try {
            const entry = await ctx.timetrack.createTimeEntry(principal.orgId, userId, input);
            return {
              message: TIME_SAVED_MESSAGE,
              timeEntryId: entry.id,
              projectId: entry.projectId,
              date: entry.date,
              durationMinutes: entry.durationMinutes,
              status: entry.status,
            };
          } catch (error) {
            // Projet clos : la règle est celle de l'UI, seul le texte est celui de l'UI-SPEC pour l'assistant.
            if (error instanceof BadRequestException && error.message === TIMER_ERRORS.PROJECT_NOT_ACTIVE) {
              throw new McpToolError(TIME_REFUSED_MESSAGE);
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
      description:
        "Prépare un brouillon de facture pour l'organisation connectée, avec les mêmes règles que l'interface : budget du projet, temps approuvé non facturé, lignes libres, acomptes à déduire, TVA par ligne. La facture reste un brouillon que l'utilisateur relit dans Kessel.",
      inputSchema: z.object({
        projectId: z.string().optional().describe("Identifiant du projet facturé, tel que renvoyé par list_projects."),
        clientOrgId: z.string().optional().describe("Identifiant du client de l'organisation à facturer."),
        dueDate: z.string().optional().describe("Date d'échéance, format ISO 8601 (ex. 2026-12-31T00:00:00.000Z)."),
        budgetLines: z.boolean().optional().describe("Vrai : reprend les lignes du budget du projet signé."),
        timeEntryIds: z
          .array(z.string())
          .max(MAX_TIME_ENTRIES)
          .optional()
          .describe("Identifiants de saisies de temps approuvées et facturables du projet (list_billable_time)."),
        freeLines: z.array(freeLineSchema).max(MAX_FREE_LINES).optional().describe("Lignes libres à facturer."),
        depositRefs: z
          .array(depositRefSchema)
          .max(MAX_DEPOSIT_REFS)
          .optional()
          .describe("Acomptes déjà encaissés à déduire de la facture finale."),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ projectId, clientOrgId, dueDate, budgetLines, timeEntryIds, freeLines, depositRefs }) =>
      runTool(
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
          return toInvoiceResult(await ctx.invoicing.createDraft(principal.orgId, userId, dto), DRAFT_CREATED_MESSAGE);
        },
        { write: true, audit: ctx.audit, targetOf: invoiceTarget },
      ),
  );

  server.registerTool(
    "update_invoice_draft",
    {
      description:
        "Modifie une facture de l'organisation connectée tant qu'elle est un brouillon : échéance, client, lignes libres (les lignes fournies remplacent toutes les lignes libres), taux de TVA des lignes de budget et de temps, acomptes. Une facture qui n'est plus un brouillon est refusée.",
      inputSchema: z.object({
        invoiceId: z.string().describe("Identifiant de la facture, tel que renvoyé par list_invoices."),
        dueDate: z.string().optional().describe("Nouvelle date d'échéance, format ISO 8601. Absent : inchangée."),
        clientOrgId: z.string().optional().describe("Nouveau client de l'organisation. Absent : inchangé."),
        freeLines: z
          .array(freeLineSchema)
          .max(MAX_FREE_LINES)
          .optional()
          .describe("Nouvelles lignes libres, remplacent toutes les lignes libres existantes. Absent : inchangées."),
        lineVatRates: z
          .array(
            z.object({
              lineId: z.string().describe("Identifiant d'une ligne de budget ou de temps de la facture."),
              vatRate: z.number().describe("Taux de TVA en fraction, entre 0 et 1."),
            }),
          )
          .max(MAX_LINE_VAT_RATES)
          .optional()
          .describe("Taux de TVA à appliquer à des lignes de budget ou de temps."),
        depositRefs: z
          .array(depositRefSchema)
          .max(MAX_DEPOSIT_REFS)
          .optional()
          .describe("Nouvelle sélection d'acomptes à déduire, remplace la précédente. Absent : inchangée."),
        operationCategory: z.string().optional().describe("Nature de l'opération : GOODS, SERVICES ou MIXED."),
      }),
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    ({ invoiceId, dueDate, clientOrgId, freeLines, lineVatRates, depositRefs, operationCategory }) =>
      runTool(
        principal,
        "update_invoice_draft",
        async () => {
          assertUuid(invoiceId);
          const existing = await ctx.invoicesRead.getForOrg(principal.orgId, invoiceId);
          if (!existing) throw new McpToolError(MCP_NOT_FOUND_MESSAGE);
          if (existing.status !== "DRAFT") throw new McpToolError(NOT_A_DRAFT_MESSAGE);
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
            return toInvoiceResult(await ctx.invoicing.updateDraft(principal.orgId, invoiceId, dto), INVOICE_UPDATED_MESSAGE);
          } catch (error) {
            // Facture émise entre la lecture et l'écriture : le service refuse sous verrou de ligne.
            if (error instanceof ForbiddenException && error.message === INVOICE_IMMUTABLE_MESSAGE) {
              throw new McpToolError(NOT_A_DRAFT_MESSAGE);
            }
            throw error;
          }
        },
        { write: true, audit: ctx.audit, targetOf: invoiceTarget },
      ),
  );
}
