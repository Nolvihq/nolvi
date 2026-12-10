import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AppShell, AuthGuard, WideAppShell } from "@/widgets/app-shell/ui/app-shell";
import { ContactsPage } from "@/pages/contacts/ui/contacts-page";
import { ContactDetailPage } from "@/pages/contacts/ui/contact-detail-page";
import { DealsPage } from "@/pages/deals/ui/deals-page";
import { PricingPage } from "@/pages/pricing/ui/pricing-page";
import { TemplatesPage } from "@/pages/templates/ui/templates-page";
import { ProposalsPage } from "@/pages/proposals/ui/proposals-page";
import { DatasetPage } from "@/pages/dataset/ui/dataset-page";
import { ProposalEditorPage } from "@/pages/proposal-editor/ui/proposal-editor-page";
import { TemplateEditorPage } from "@/pages/proposal-editor/ui/template-editor-page";
import { PublicProposalPage } from "@/pages/public-proposal/ui/public-proposal-page";
import { PublicPaymentPage } from "@/pages/public-payment/ui/public-payment-page";
import { ProjectsPage } from "@/pages/projects/ui/projects-page";
import { ProjectDetailPage } from "@/pages/project-detail/ui/project-detail-page";
import { TimePage } from "@/pages/time/ui/time-page";
import { ProfitabilityPage } from "@/pages/profitability/ui/profitability-page";
import { InvoicesPage } from "@/pages/invoices/ui/invoices-page";
import { InvoiceComposePage } from "@/pages/invoice-compose/ui/invoice-compose-page";
import { InvoiceDetailPage } from "@/pages/invoice-detail/ui/invoice-detail-page";
import { BankingPage } from "@/pages/banking/ui/banking-page";
import { PipelinePage } from "@/pages/pipeline/ui/pipeline-page";
import { OrganisationsPage } from "@/pages/organisations/ui/organisations-page";
import { OrganisationDetailPage } from "@/pages/organisations/ui/organisation-detail-page";
import { SettingsApiPage } from "@/pages/settings-api/ui/settings-api-page";
import { SettingsVatPage } from "@/pages/settings-vat/ui/settings-vat-page";
import { SettingsLegalPage } from "@/pages/settings-legal/ui/settings-legal-page";
import { SettingsEinvoicingPage } from "@/pages/settings-einvoicing/ui/settings-einvoicing-page";
import { SettingsBrandingPage } from "@/pages/settings-branding/ui/settings-branding-page";
import { SettingsAiPage } from "@/pages/settings-ai/ui/settings-ai-page";
import { SettingsSsoPage } from "@/pages/settings-sso/ui/settings-sso-page";
import { SettingsAssistantsPage } from "@/pages/settings-assistants/ui/settings-assistants-page";
import { SettingsDataPage } from "@/pages/settings-data/ui/settings-data-page";
import { LoginPage } from "@/pages/login/ui/login-page";
import { ForgotPasswordPage } from "@/pages/forgot-password/ui/forgot-password-page";
import { ResetPasswordPage } from "@/pages/reset-password/ui/reset-password-page";
import { VerifyEmailPage } from "@/pages/verify-email/ui/verify-email-page";
import { OnboardingPage } from "@/pages/onboarding/ui/onboarding-page";
import { ConsentPage } from "@/pages/consent/ui/consent-page";
import { LegalPage } from "@/pages/legal/ui/legal-page";
import { Toaster } from "@/shared/ui/sonner";
import { createQueryClient } from "./query-client";

// App shell (couche `app` de la FSD). Câble UNE SEULE FOIS la couche data : QueryClientProvider
// (cache server-state TanStack), BrowserRouter + routes dans le layout AppShell, et le Toaster sonner.
// Les pages métier vivent dans la couche `pages`.

const queryClient = createQueryClient();

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          {/* Login/signup, mot de passe oublié et réinitialisation — hors AppShell, pas de session requise. */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          {/* Textes légaux publics (RGPD-03) : hors shells, sans session, client public sans cookie. */}
          <Route path="/legal/cgu" element={<LegalPage slug="cgu" />} />
          <Route path="/legal/confidentialite" element={<LegalPage slug="confidentialite" />} />
          {/* Assistant d'après inscription : shell de concentration (sans sidebar), sous la garde de session
              et d'acceptation des textes, sans la redirection d'assistant (U-02). */}
          <Route
            path="/onboarding"
            element={
              <AuthGuard>
                <OnboardingPage />
              </AuthGuard>
            }
          />
          {/* Consentement d'un assistant IA (MCP-04) : même enveloppe que /onboarding, sans la redirection
              d'assistant, et ouvert aussi sur mobile (le flux démarre depuis un client IA). */}
          <Route
            path="/consent"
            element={
              <AuthGuard allowMobile>
                <ConsentPage />
              </AuthGuard>
            }
          />
          <Route element={<AppShell />}>
            <Route path="/" element={<ContactsPage />} />
            <Route path="/contacts/:id" element={<ContactDetailPage />} />
            <Route path="/deals" element={<DealsPage />} />
            <Route path="/proposals" element={<ProposalsPage />} />
            <Route path="/dataset" element={<DatasetPage />} />
            <Route path="/pricing" element={<PricingPage />} />
            <Route path="/templates" element={<TemplatesPage />} />
            <Route path="/pipeline" element={<PipelinePage />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/projects/:id" element={<ProjectDetailPage />} />
            <Route path="/time" element={<TimePage />} />
            <Route path="/profitability"element={<ProfitabilityPage />} />
            <Route path="/invoices" element={<InvoicesPage />} />
            <Route path="/invoices/new" element={<InvoiceComposePage />} />
            <Route path="/invoices/:id" element={<InvoiceDetailPage />} />
            <Route path="/banking" element={<BankingPage />} />
            <Route path="/organisations" element={<OrganisationsPage />} />
            <Route path="/organisations/:id" element={<OrganisationDetailPage />} />
            <Route path="/settings/api" element={<SettingsApiPage />} />
            <Route path="/settings/assistants" element={<SettingsAssistantsPage />} />
            <Route path="/settings/vat" element={<SettingsVatPage />} />
            <Route path="/settings/legal" element={<SettingsLegalPage />} />
            <Route path="/settings/einvoicing" element={<SettingsEinvoicingPage />} />
            <Route path="/settings/branding" element={<SettingsBrandingPage />} />
            <Route path="/settings/ai" element={<SettingsAiPage />} />
            <Route path="/settings/sso" element={<SettingsSsoPage />} />
            <Route path="/settings/data" element={<SettingsDataPage />} />
          </Route>
          {/* Éditeur pleine largeur (échappe au cap max-w-6xl) : proposition + template. */}
          <Route element={<WideAppShell />}>
            <Route path="/proposals/:id" element={<ProposalEditorPage />} />
            <Route
              path="/proposals/templates/:id/edit"
              element={<TemplateEditorPage />}
            />
          </Route>
          {/* Surface PUBLIQUE client (DELIV-01/02/03) : ISOLÉE du dashboard authentifié — montée HORS
              de tout layout AppShell/WideAppShell (aucune sidebar/chrome, aucune session). Le token
              dans l'URL est le secret d'accès ; le client public (publicApi) n'envoie jamais de cookie. */}
          <Route path="/p/:token" element={<PublicProposalPage />} />
          {/* Page de paiement publique tokenisée (PAY-02) — hors AppShell, cookie-less, T-3-web-iso. */}
          <Route path="/pay/:token" element={<PublicPaymentPage />} />
        </Routes>
      </BrowserRouter>
      <Toaster />
    </QueryClientProvider>
  );
}
