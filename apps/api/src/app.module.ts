import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ThrottlerModule } from "@nestjs/throttler";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { AuthModule } from "@thallesp/nestjs-better-auth";
import { auth } from "@nolvi/auth";
import { envValidationSchema } from "./config/env.validation";
import { i18nModuleConfig } from "./i18n/i18n.module";
import { CrmService } from "@nolvi/crm";
import {
  DeliveryService,
  OutcomeService,
  PdfService,
  ProposalsService,
  SigningService,
  StorageService,
} from "@nolvi/proposals";
import { AiProposalService, PROPOSAL_GENERATOR, createProposalGenerator, readAiProviderConfig } from "@nolvi/ai";
import { ProjectsService } from "@nolvi/projects";
import { TimerService, TimetrackService } from "@nolvi/timetrack";
import { BankingService } from "@nolvi/banking";
import {
  CreditNoteService,
  FacturxClientService,
  InvoiceIssueService,
  InvoicePdfService,
  InvoicingService,
} from "@nolvi/invoicing";
import { PaymentService, stripeProvider } from "@nolvi/payments";
import { EditionModule } from "./edition/edition.module";
import { HealthController } from "./health/health.controller";
import { ProjectsController } from "./projects/projects.controller";
import { TasksController } from "./projects/tasks.controller";
import { SettingsController } from "./settings/settings.controller";
import { OrgSettingsController } from "./settings/org-settings.controller";
import { OrgSettingsService } from "./settings/org-settings.service";
import { ClientOrgsController } from "./client-orgs/client-orgs.controller";
import { ContactsController } from "./contacts/contacts.controller";
import { DealsController } from "./deals/deals.controller";
import { ProposalsController } from "./proposals/proposals.controller";
import { ProposalDepositReadinessService } from "./proposals/proposal-deposit-readiness.service";
import { AiProposalsController } from "./proposals/ai-proposals.controller";
import { AiGenerationService } from "./ai/ai-generation.service";
import { OutcomesController } from "./proposals/outcomes.controller";
import { TemplatesController } from "./proposals/templates.controller";
import { PricingController } from "./pricing/pricing.controller";
import { PublicProposalsController } from "./public/public-proposals.controller";
import { StripeWebhookController } from "./webhooks/stripe.controller";
import { PublicPaymentsController } from "./public/public-payments.controller";
import { PortalAuthController, PortalMeController } from "./portal/portal-auth.controller";
import { PortalIssueController } from "./portal/portal-issue.controller";
import { PortalController } from "./portal/portal.controller";
import { PortalFilesController } from "./contacts/portal-files.controller";
import { TimeEntriesController } from "./time-entries/time-entries.controller";
import { BankingController } from "./banking/banking.controller";
import { BankingImportService } from "./banking/banking-import.service";
import { BankingReconcileService } from "./banking/banking-reconcile.service";
import { TimerController } from "./timer/timer.controller";
import { TimeAggregateService } from "./time-entries/time-aggregate.service";
import { TimeEntriesReadService } from "./time-entries/time-entries-read.service";
import { ProfitabilityController } from "./profitability/profitability.controller";
import { ProfitabilityReadService } from "./profitability/profitability-read.service";
import { RevenueReadService } from "./profitability/revenue-read.service";
import { LegacyDepositsReadService } from "./profitability/legacy-deposits-read.service";
import { OccupancyReadService } from "./profitability/occupancy-read.service";
import { ExportsService } from "./profitability/exports.service";
import { MemberProfileService } from "./profitability/member-profile.service";
import { InvoicesController } from "./invoices/invoices.controller";
import { InvoicesReadService } from "./invoices/invoices-read.service";
import { InvoiceFinalizationService } from "./invoices/invoice-finalization.service";
import { InvoicePayService } from "./invoices/invoice-pay.service";
import { DepositInvoiceService } from "./invoices/deposit-invoice.service";
import { DepositEmailSweepJob } from "./invoices/deposit-email-sweep.job";
import { DepositDraftAlertService } from "./invoices/deposit-draft-alert.service";
import { InvoiceEmailService } from "./invoices/invoice-email.service";
import { InvoiceLegalGuard } from "./invoices/invoice-legal.guard";
import { PortalAuthService } from "./portal/portal-auth.service";
import { PortalDataService } from "./portal/portal-data.service";
import { ClientPortalGuard } from "./portal/guards/client-portal.guard";
import { V1Module } from "./v1/v1.module";
import { WebhooksOutboundModule } from "./webhooks/webhooks-outbound.module";
import { RbacModule } from "./rbac/rbac.module";
import { JobsModule } from "./jobs/jobs.module";
import { MailModule } from "./mail/mail.module";
import { InstanceModule } from "./instance/instance.module";
import { OrgAiModule } from "./org-ai/org-ai.module";
import { SsoModule } from "./sso/sso.module";
import { OnboardingModule } from "./onboarding/onboarding.module";
import { DashboardThrottleModule } from "./throttle/dashboard-throttle.module";
import { CrmOverviewService } from "./crm/crm-overview.service";
import { OrgDeletionController } from "./org-deletion/org-deletion.controller";
import { OrgDeletionService } from "./org-deletion/org-deletion.service";
import { DATA_EXPORTS_CONTROLLERS, DATA_EXPORTS_PROVIDERS } from "./data-exports/data-exports.providers";
import { MCP_CONTROLLERS, MCP_PROVIDERS } from "./mcp/mcp.providers";
import { V1_APP_CONTROLLERS } from "./v1/v1-app.controllers";
import { EINVOICING_CONTROLLERS, EINVOICING_PROVIDERS } from "./einvoicing/einvoicing.providers";
import { REFUND_CONTROLLERS, REFUND_PROVIDERS } from "./refunds/refund.providers";

// App shell NestJS (FOUND-02/03). AuthModule.forRoot monte l'instance Better Auth (source
// canonique org) + installe un AuthGuard GLOBAL : toutes les routes sont protégées par défaut.
// @AllowAnonymous() ouvre explicitement une route ; @OrgRoles([...]) restreint par rôle org.
//
// CRM (Phase 2) : ContactsController + DealsController (api/contacts, api/deals) injectent CrmService
// (@nolvi/crm), enregistré comme provider pour que le DI NestJS le résolve.
// ThrottlerModule.forRoot : rate-limit in-memory (mono-instance self-host v0, RESEARCH A1). Le
// ThrottlerGuard est appliqué de façon CIBLÉE via @UseGuards sur les contrôleurs publics. Les routes à session
// du dashboard ont une limite large par utilisateur (DashboardThrottleModule, APP_GUARD).
//
// Module Project (Phase 2, Plan 03) : ProjectsController (GET list/detail/tasks, PATCH status) +
// TasksController (PATCH done) injectent ProjectsService (@nolvi/projects). Kysely reads,
// Prisma writes — convention stack CLAUDE.md. Isolation org : Kysely WHERE orgId + forOrg writes.
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
      validationOptions: { libraryOptions: { abortEarly: true } },
    }),
    AuthModule.forRoot({ auth }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 20 }]),
    EventEmitterModule.forRoot({ wildcard: false, delimiter: ".", verboseMemoryLeak: false, ignoreErrors: false }),
    i18nModuleConfig,
    V1Module,
    WebhooksOutboundModule,
    JobsModule,
    MailModule,
    RbacModule,
    InstanceModule,
    OrgAiModule,
    SsoModule,
    OnboardingModule,
    DashboardThrottleModule,
    // Édition (D5, D7) : dernier import, vide sans clé de licence valide ; ajoute le module entreprise sinon.
    EditionModule.registerAsync(),
  ],
  controllers: [
    HealthController,
    SettingsController,
    OrgSettingsController,
    ClientOrgsController,
    ContactsController,
    DealsController,
    ProposalsController,
    AiProposalsController,
    OutcomesController,
    TemplatesController,
    PricingController,
    PublicProposalsController,
    StripeWebhookController,
    PublicPaymentsController,
    ProjectsController,
    TasksController,
    PortalAuthController,
    PortalMeController,
    PortalIssueController,
    PortalController,
    PortalFilesController,
    TimeEntriesController,
    TimerController,
    BankingController,
    InvoicesController,
    ProfitabilityController,
    ...DATA_EXPORTS_CONTROLLERS,
    ...MCP_CONTROLLERS,
    ...V1_APP_CONTROLLERS,
    ...EINVOICING_CONTROLLERS,
    ...REFUND_CONTROLLERS,
    OrgDeletionController,
  ],
  // PROPOSAL_GENERATOR (token DI Symbol) : fournisseur déclaré par AI_PROVIDER, lu au démarrage (D-12, D-13) ;
  // sans AI_PROVIDER, un générateur qui lève AiUnavailableError (503). En test e2e, on l'override
  // par FakeProposalGenerator (.overrideProvider) — la SEULE I/O fakée (la DB reste réelle).
  providers: [
    CrmService,
    CrmOverviewService,
    PdfService,
    ProposalsService,
    ProposalDepositReadinessService,
    SigningService,
    StorageService,
    DeliveryService,
    OutcomeService,
    AiProposalService,
    AiGenerationService,
    ProjectsService,
    TimetrackService,
    BankingService,
    BankingImportService,
    BankingReconcileService,
    TimerService,
    TimeAggregateService,
    TimeEntriesReadService,
    ProfitabilityReadService,
    RevenueReadService,
    LegacyDepositsReadService,
    OccupancyReadService,
    ExportsService,
    MemberProfileService,
    InvoicingService,
    InvoiceIssueService,
    CreditNoteService,
    InvoicePdfService,
    FacturxClientService,
    InvoicesReadService,
    InvoicePayService,
    DepositInvoiceService,
    DepositDraftAlertService,
    DepositEmailSweepJob,
    InvoiceEmailService,
    InvoiceFinalizationService,
    InvoiceLegalGuard,
    PaymentService,
    stripeProvider,
    { provide: PROPOSAL_GENERATOR, useFactory: () => createProposalGenerator(readAiProviderConfig(process.env)) },
    PortalAuthService,
    PortalDataService,
    ClientPortalGuard,
    OrgSettingsService,
    ...DATA_EXPORTS_PROVIDERS,
    ...MCP_PROVIDERS,
    ...EINVOICING_PROVIDERS,
    ...REFUND_PROVIDERS,
    OrgDeletionService,
  ],
})
export class AppModule {}
