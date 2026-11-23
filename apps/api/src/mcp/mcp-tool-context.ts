import { Inject, Injectable } from "@nestjs/common";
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
