// @kessel/shared/contracts/account — Contrat d'API de la phase 4 v1.3 (inscription, onboarding, RGPD).
//
// SOURCE DE VÉRITÉ UNIQUE front/back : codes d'erreur (const-objects, valeur = clé), DTO et inputs.
// TypeScript PUR — aucun import de framework. Les routes sont indiquées au-dessus de chaque DTO,
// avec le plan qui les implémente ; ces noms font foi (ceux de l'UI-SPEC étaient illustratifs).

import type { SignupMode } from "./instance-config";
import type { MissingLegalField } from "./legal-identity";
import type { ModelTestStatus } from "./validated-models";

// === Codes d'erreur ===

export const SIGNUP_ERROR_CODE = {
  SIGNUP_CLOSED: "SIGNUP_CLOSED",
  INSTALL_CODE_INVALID: "INSTALL_CODE_INVALID",
  CAPTCHA_INVALID: "CAPTCHA_INVALID",
  DISPOSABLE_EMAIL: "DISPOSABLE_EMAIL",
  TERMS_REQUIRED: "TERMS_REQUIRED",
} as const;
export type SignupErrorCode = (typeof SIGNUP_ERROR_CODE)[keyof typeof SIGNUP_ERROR_CODE];

export const ACCOUNT_ERROR_CODE = {
  QUOTA_EXCEEDED: "QUOTA_EXCEEDED",
  AI_DISABLED_FOR_ORG: "AI_DISABLED_FOR_ORG",
  SMTP_NOT_CONFIGURED: "SMTP_NOT_CONFIGURED",
  LEGAL_VERSION_MISMATCH: "LEGAL_VERSION_MISMATCH",
  LEGAL_DOCUMENT_UNAVAILABLE: "LEGAL_DOCUMENT_UNAVAILABLE",
  TERMS_PENDING: "TERMS_PENDING",
  EXPORT_IN_PROGRESS: "EXPORT_IN_PROGRESS",
  EXPORT_NOT_FOUND: "EXPORT_NOT_FOUND",
  EXPORT_NOT_READY: "EXPORT_NOT_READY",
  EXPORT_EXPIRED: "EXPORT_EXPIRED",
  EXPORT_NOT_DOWNLOADED: "EXPORT_NOT_DOWNLOADED",
  PERIOD_INVALID: "PERIOD_INVALID",
  INVALID_PASSWORD: "INVALID_PASSWORD",
  ORG_NAME_MISMATCH: "ORG_NAME_MISMATCH",
  KEEP_INVOICES_REQUIRED: "KEEP_INVOICES_REQUIRED",
  ORG_HAS_OTHER_OWNERS: "ORG_HAS_OTHER_OWNERS",
  USER_OWNS_OTHER_ORG: "USER_OWNS_OTHER_ORG",
  MODEL_OUTPUT_MALFORMED: "MODEL_OUTPUT_MALFORMED",
  AI_NOT_CONFIGURED: "AI_NOT_CONFIGURED",
  AI_PROVIDER_UNAVAILABLE: "AI_PROVIDER_UNAVAILABLE",
} as const;
export type AccountErrorCode = (typeof ACCOUNT_ERROR_CODE)[keyof typeof ACCOUNT_ERROR_CODE];

// === Documents légaux ===

export type LegalDocument = "terms" | "privacy";

/** Slug d'URL de chaque document : `/cgu`, `/confidentialite`. */
export const LEGAL_DOCUMENT_SLUG = { terms: "cgu", privacy: "confidentialite" } as const;

// === Inscription ===

/** `GET /api/public/signup-config` (plan 03). */
export interface PublicSignupConfigDto {
  mode: SignupMode;
  signupOpen: boolean;
  firstAccount: boolean;
  captchaEnabled: boolean;
  smtpConfigured: boolean;
  termsVersion: string;
  privacyVersion: string;
  ai: { provider: string; region: string | null } | null;
}

export interface ProcessorDto {
  key: "hosting" | "smtp" | "stripe" | "ai";
  name: string | null;
  role: string | null;
  country: string | null;
}

/** `GET /api/public/legal/:slug` (plan 12). */
export interface LegalDocumentDto {
  document: LegalDocument;
  title: string;
  version: string;
  markdown: string;
  isTemplate: boolean;
  processors: ProcessorDto[] | null;
}

export interface PendingTerm {
  document: LegalDocument;
  version: string;
}

/** `GET /api/me/access` (plan 11). */
export interface AccessStateDto {
  pendingTerms: PendingTerm[];
  isFirstAcceptance: boolean;
  onboardingCompleted: boolean;
  orgName: string;
  role: string;
}

/** `POST /api/me/legal-acceptances` (plan 11). */
export interface AcceptLegalInput {
  documents: PendingTerm[];
}

// `PATCH /api/orgs/me/settings` accepte `name` ; `POST /api/orgs/me/onboarding/complete` (owner) (plan 11).

// === Checklist de premier lancement ===

export interface InstanceStatusDto {
  smtp: boolean;
  stripe: boolean;
  ai: { configured: boolean; provider: string | null; model: string | null; modelStatus: ModelTestStatus | null };
  publicUrlIsLocal: boolean;
}

/** `GET /api/orgs/me/checklist` (plan 11). */
export interface FirstRunChecklistDto {
  orgId: string;
  steps: {
    legalIdentity: { done: boolean; missing: MissingLegalField[] };
    firstClient: { done: boolean };
    firstProposalSent: { done: boolean };
    firstInvoiceIssued: { done: boolean };
  };
  doneCount: number;
  total: 4;
  instance: InstanceStatusDto | null;
}

// === Quotas et IA ===

export type UsageKind = "AI" | "PDF";

export interface UsageSummaryDto {
  period: string;
  resetAt: string;
  ai: { used: number; limit: number | null };
  pdf: { used: number; limit: number | null };
}

/** Corps du HTTP 429. `AI_DISABLED_FOR_ORG` répond en 403. */
export interface QuotaExceededBody {
  code: typeof ACCOUNT_ERROR_CODE.QUOTA_EXCEEDED;
  message: string;
  kind: UsageKind;
  used: number;
  limit: number;
  resetAt: string;
}

/** `GET` et `PATCH /api/orgs/me/ai` (plan 08). */
export interface OrgAiSettingsDto {
  enabled: boolean;
  configured: boolean;
  provider: string | null;
  model: string | null;
  region: string | null;
  modelStatus: ModelTestStatus | null;
  usage: UsageSummaryDto;
}

// === Exports ===

export type OrgExportKind = "RGPD" | "INVOICES";
export type OrgExportStatus = "PENDING" | "RUNNING" | "DONE" | "FAILED";
export type OrgExportDelivery = "ATTACHMENT" | "LINK";

export interface OrgExportDto {
  id: string;
  kind: OrgExportKind;
  period: string | null;
  status: OrgExportStatus;
  delivery: OrgExportDelivery | null;
  sizeBytes: number | null;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
  downloadedAt: string | null;
  errorCode: string | null;
}

export interface MonthlyExportSettingsDto {
  enabled: boolean;
  available: boolean;
  recipient: string | null;
  periods: string[];
}

/**
 * `GET /api/orgs/me/exports`, `POST /api/orgs/me/exports` (202), `GET /api/orgs/me/exports/:id/download` (plan 13) ;
 * `PATCH /api/orgs/me/invoice-export` `{ enabled }`, `POST /api/orgs/me/invoice-exports` `{ period }` (plan 18).
 */
export interface OrgExportListDto {
  rgpd: OrgExportDto[];
  invoices: OrgExportDto[];
  deletionExportReady: boolean;
  monthly: MonthlyExportSettingsDto;
}

// === Suppression de l'organisation ===

/** `POST /api/orgs/me/deletion` (204, plan 19). */
export interface DeleteOrgInput {
  password: string;
  orgName: string;
  keepInvoices: boolean;
}
