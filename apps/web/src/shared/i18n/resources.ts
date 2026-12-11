// Registre statique des catalogues web : un import par fichier locales/{fr,en}/<namespace>.json (pas de glob,
// l'inventaire reste lisible et vérifié par i18n.spec.tsx). Ajouter un namespace = ajouter ses deux fichiers ici.

import frCommon from "../../locales/fr/common.json";
import frSettingsVat from "../../locales/fr/settings-vat.json";
import frVat from "../../locales/fr/vat.json";
import frEinvoicing from "../../locales/fr/einvoicing.json";
import frRefund from "../../locales/fr/refund.json";
import frShell from "../../locales/fr/shell.json";
import frAuth from "../../locales/fr/auth.json";
import frOnboarding from "../../locales/fr/onboarding.json";
import frConsent from "../../locales/fr/consent.json";
import frInvoice from "../../locales/fr/invoice.json";
import frInvoiceIssue from "../../locales/fr/invoice-issue.json";
import frInvoicePayment from "../../locales/fr/invoice-payment.json";
import frInvoiceDetail from "../../locales/fr/invoice-detail.json";
import frInvoiceCompose from "../../locales/fr/invoice-compose.json";
import frInvoiceList from "../../locales/fr/invoice-list.json";
import frPublicPayment from "../../locales/fr/public-payment.json";
import frLegal from "../../locales/fr/legal.json";
import frSettingsLegal from "../../locales/fr/settings-legal.json";
import frProposals from "../../locales/fr/proposals.json";
import frProposalEditor from "../../locales/fr/proposal-editor.json";
import frPublicProposal from "../../locales/fr/public-proposal.json";
import frTemplates from "../../locales/fr/templates.json";
import frPricing from "../../locales/fr/pricing.json";
import frTimeEntry from "../../locales/fr/time-entry.json";
import frTime from "../../locales/fr/time.json";
import frProfitability from "../../locales/fr/profitability.json";
import frProjects from "../../locales/fr/projects.json";
import frCrm from "../../locales/fr/crm.json";
import frOrganisations from "../../locales/fr/organisations.json";
import frSettingsApi from "../../locales/fr/settings-api.json";
import frSettingsAssistants from "../../locales/fr/settings-assistants.json";
import frSettingsAi from "../../locales/fr/settings-ai.json";
import frSettingsSso from "../../locales/fr/settings-sso.json";
import frSettingsData from "../../locales/fr/settings-data.json";
import frSettingsBranding from "../../locales/fr/settings-branding.json";
import frBanking from "../../locales/fr/banking.json";
import enCommon from "../../locales/en/common.json";
import enSettingsVat from "../../locales/en/settings-vat.json";
import enVat from "../../locales/en/vat.json";
import enEinvoicing from "../../locales/en/einvoicing.json";
import enRefund from "../../locales/en/refund.json";
import enShell from "../../locales/en/shell.json";
import enAuth from "../../locales/en/auth.json";
import enOnboarding from "../../locales/en/onboarding.json";
import enConsent from "../../locales/en/consent.json";
import enInvoice from "../../locales/en/invoice.json";
import enInvoiceIssue from "../../locales/en/invoice-issue.json";
import enInvoicePayment from "../../locales/en/invoice-payment.json";
import enInvoiceDetail from "../../locales/en/invoice-detail.json";
import enInvoiceCompose from "../../locales/en/invoice-compose.json";
import enInvoiceList from "../../locales/en/invoice-list.json";
import enPublicPayment from "../../locales/en/public-payment.json";
import enLegal from "../../locales/en/legal.json";
import enSettingsLegal from "../../locales/en/settings-legal.json";
import enProposals from "../../locales/en/proposals.json";
import enProposalEditor from "../../locales/en/proposal-editor.json";
import enPublicProposal from "../../locales/en/public-proposal.json";
import enTemplates from "../../locales/en/templates.json";
import enPricing from "../../locales/en/pricing.json";
import enTimeEntry from "../../locales/en/time-entry.json";
import enTime from "../../locales/en/time.json";
import enProfitability from "../../locales/en/profitability.json";
import enProjects from "../../locales/en/projects.json";
import enCrm from "../../locales/en/crm.json";
import enOrganisations from "../../locales/en/organisations.json";
import enSettingsApi from "../../locales/en/settings-api.json";
import enSettingsAssistants from "../../locales/en/settings-assistants.json";
import enSettingsAi from "../../locales/en/settings-ai.json";
import enSettingsSso from "../../locales/en/settings-sso.json";
import enSettingsData from "../../locales/en/settings-data.json";
import enSettingsBranding from "../../locales/en/settings-branding.json";
import enBanking from "../../locales/en/banking.json";

export const NAMESPACES = [
  "common",
  "settings-vat",
  "vat",
  "einvoicing",
  "refund",
  "shell",
  "auth",
  "onboarding",
  "consent",
  "invoice",
  "invoice-issue",
  "invoice-payment",
  "invoice-detail",
  "invoice-compose",
  "invoice-list",
  "public-payment",
  "legal",
  "settings-legal",
  "proposals",
  "proposal-editor",
  "public-proposal",
  "templates",
  "pricing",
  "time-entry",
  "time",
  "profitability",
  "projects",
  "crm",
  "organisations",
  "settings-api",
  "settings-assistants",
  "settings-ai",
  "settings-sso",
  "settings-data",
  "settings-branding",
  "banking",
] as const;

export type Namespace = (typeof NAMESPACES)[number];

const fr: Record<Namespace, object> = {
  "common": frCommon,
  "settings-vat": frSettingsVat,
  "vat": frVat,
  "einvoicing": frEinvoicing,
  "refund": frRefund,
  "shell": frShell,
  "auth": frAuth,
  "onboarding": frOnboarding,
  "consent": frConsent,
  "invoice": frInvoice,
  "invoice-issue": frInvoiceIssue,
  "invoice-payment": frInvoicePayment,
  "invoice-detail": frInvoiceDetail,
  "invoice-compose": frInvoiceCompose,
  "invoice-list": frInvoiceList,
  "public-payment": frPublicPayment,
  "legal": frLegal,
  "settings-legal": frSettingsLegal,
  "proposals": frProposals,
  "proposal-editor": frProposalEditor,
  "public-proposal": frPublicProposal,
  "templates": frTemplates,
  "pricing": frPricing,
  "time-entry": frTimeEntry,
  "time": frTime,
  "profitability": frProfitability,
  "projects": frProjects,
  "crm": frCrm,
  "organisations": frOrganisations,
  "settings-api": frSettingsApi,
  "settings-assistants": frSettingsAssistants,
  "settings-ai": frSettingsAi,
  "settings-sso": frSettingsSso,
  "settings-data": frSettingsData,
  "settings-branding": frSettingsBranding,
  "banking": frBanking,
};

const en: Record<Namespace, object> = {
  "common": enCommon,
  "settings-vat": enSettingsVat,
  "vat": enVat,
  "einvoicing": enEinvoicing,
  "refund": enRefund,
  "shell": enShell,
  "auth": enAuth,
  "onboarding": enOnboarding,
  "consent": enConsent,
  "invoice": enInvoice,
  "invoice-issue": enInvoiceIssue,
  "invoice-payment": enInvoicePayment,
  "invoice-detail": enInvoiceDetail,
  "invoice-compose": enInvoiceCompose,
  "invoice-list": enInvoiceList,
  "public-payment": enPublicPayment,
  "legal": enLegal,
  "settings-legal": enSettingsLegal,
  "proposals": enProposals,
  "proposal-editor": enProposalEditor,
  "public-proposal": enPublicProposal,
  "templates": enTemplates,
  "pricing": enPricing,
  "time-entry": enTimeEntry,
  "time": enTime,
  "profitability": enProfitability,
  "projects": enProjects,
  "crm": enCrm,
  "organisations": enOrganisations,
  "settings-api": enSettingsApi,
  "settings-assistants": enSettingsAssistants,
  "settings-ai": enSettingsAi,
  "settings-sso": enSettingsSso,
  "settings-data": enSettingsData,
  "settings-branding": enSettingsBranding,
  "banking": enBanking,
};

export const resources: Record<"fr" | "en", Record<Namespace, object>> = { fr, en };
