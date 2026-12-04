// portalApi — client fetch portail (JWT cookie httpOnly).
// Toutes les requêtes utilisent credentials:"include" pour envoyer le cookie portal_session.
// Proxy /portal → localhost:3000 configuré dans apps/portal/vite.config.ts (Plan 01).

// OrgBrandingDto : source de vérité unique @nolvi/shared (anti-drift front/back).
export type { OrgBrandingDto } from "@nolvi/shared";
import type { OrgBrandingDto } from "@nolvi/shared";
import { i18n } from "@/shared/i18n";

// ---- DTOs (miroir des DTOs Plan 03 côté API) ----

export type PortalProposalDto = {
  id: string;
  title: string;
  status: "DRAFT" | "SENT" | "SIGNED";
  createdAt: string;
};

export type PortalTaskDto = {
  id: string;
  title: string;
  done: boolean;
};

export type PortalProjectDto = {
  id: string;
  title: string;
  status: "ACTIVE" | "COMPLETED" | "CANCELLED";
  tasks: PortalTaskDto[];
};

export type PortalPaymentDto = {
  id: string;
  kind: "DEPOSIT" | "BALANCE" | "INVOICE";
  status: "PENDING" | "PAID" | "FAILED";
  amountCents: number;
  currency: string;
};

// PORT-05 : fichiers partagés par l'agence (TTL 5 min — URL présignée MinIO).
export type PortalFileDto = {
  id: string;
  contactId: string;
  orgId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  // URL présignée MinIO en mode s3, ou chemin same-origin /portal/files/:id/download en mode local.
  presignedUrl: string;
};

export type PortalMeDto = {
  contactId: string;
  orgId: string;
};

// ---- Error types ----

export class PortalUnauthorizedError extends Error {
  constructor() {
    super("Portal session unauthorized");
    this.name = "PortalUnauthorizedError";
  }
}

// ---- Fetch helper ----

// Langue active du portail, toujours fr ou en (jamais une chaîne brute du navigateur).
function acceptLanguage(): "fr" | "en" {
  return i18n.language === "en" ? "en" : "fr";
}

async function portalFetch<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: "include", headers: { "Accept-Language": acceptLanguage() } });
  if (res.status === 401) throw new PortalUnauthorizedError();
  if (!res.ok) throw new Error(`Portal API ${path} -> ${res.status}`);
  return res.json() as Promise<T>;
}

// ---- Public API ----

export const portalApi = {
  me: () => portalFetch<PortalMeDto>("/portal/me"),
  proposals: () => portalFetch<PortalProposalDto[]>("/portal/proposals"),
  project: () => portalFetch<PortalProjectDto | null>("/portal/project"),
  payments: () => portalFetch<PortalPaymentDto[]>("/portal/payments"),
  // PORT-05 : liste fichiers partagés avec URL présignée TTL 5 min (jamais en cache côté client).
  files: () => portalFetch<PortalFileDto[]>("/portal/files"),
  // PORT-07 : branding de l'org (logo + brandColor) — résolu par JWT orgId (T-8-brand-iso).
  branding: () => portalFetch<OrgBrandingDto>("/portal/branding"),
  exchange: (token: string) =>
    fetch("/portal/auth/exchange", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", "Accept-Language": acceptLanguage() },
      body: JSON.stringify({ token }),
    }),
};
