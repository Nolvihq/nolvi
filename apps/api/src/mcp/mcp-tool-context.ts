import { Inject, Injectable } from "@nestjs/common";
import type { I18nService } from "nestjs-i18n";
import { CrmService } from "@kessel/crm";
import { InvoicingService } from "@kessel/invoicing";
import { ProjectsService } from "@kessel/projects";
import { ProposalsService } from "@kessel/proposals";
import { TimetrackService } from "@kessel/timetrack";
import { AiGenerationService } from "../ai/ai-generation.service";
import { InvoiceLegalGuard } from "../invoices/invoice-legal.guard";
import { InvoicesReadService } from "../invoices/invoices-read.service";
import { ProfitabilityReadService } from "../profitability/profitability-read.service";
import { TimeEntriesReadService } from "../time-entries/time-entries-read.service";
import type { ApiLocale } from "../i18n/locale";
import { translateExceptionBody, type I18nErrorBody } from "../i18n/translate-exception";
import { McpAuditService } from "./mcp-audit.service";

// Services de domaine injectés une seule fois pour tous les groupes d'outils (plans 05, 08, 15) : ces plans
// n'éditent ni app.module.ts ni mcp.providers.ts.
@Injectable()
export class McpToolContext {
  constructor(
    @Inject(ProjectsService) readonly projects: ProjectsService,
    @Inject(ProposalsService) readonly proposals: ProposalsService,
    @Inject(CrmService) readonly crm: CrmService,
    @Inject(InvoicesReadService) readonly invoicesRead: InvoicesReadService,
    @Inject(TimeEntriesReadService) readonly timeEntriesRead: TimeEntriesReadService,
    @Inject(ProfitabilityReadService) readonly profitabilityRead: ProfitabilityReadService,
    @Inject(TimetrackService) readonly timetrack: TimetrackService,
    @Inject(InvoicingService) readonly invoicing: InvoicingService,
    @Inject(InvoiceLegalGuard) readonly invoiceLegalGuard: InvoiceLegalGuard,
    @Inject(McpAuditService) readonly audit: McpAuditService,
    @Inject(AiGenerationService) readonly aiGeneration: AiGenerationService,
  ) {}
}

// Traducteur lié à la langue d'un principal (I18N-01, D-24) : le serveur MCP est construit par requête, chaque groupe
// d'outils reçoit celui de l'organisation connectée. Les clés sont celles de `apps/api/src/i18n/{fr,en}/mcp.json`,
// écrites sans le préfixe « mcp. » ; interpolation nestjs-i18n en `{nom}`.
export interface McpI18n {
  readonly locale: ApiLocale;
  t(key: string, args?: Record<string, unknown>): string;
  // Refus métier relayé d'un service de domaine : texte de la langue de l'organisation, jamais de clé ni d'argument brut.
  refusal(body: I18nErrorBody): string;
}

export function createMcpI18n(i18n: I18nService, locale: ApiLocale): McpI18n {
  return {
    locale,
    t: (key, args) => String(i18n.translate(`mcp.${key}`, { lang: locale, args })),
    refusal: (body) => String(translateExceptionBody(i18n, body, locale).message),
  };
}
