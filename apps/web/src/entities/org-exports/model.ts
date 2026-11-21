import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";

// Exports de l'organisation (RGPD-01, RGPD-04, 04-UI-SPEC Surface 7 et 9, D-19 à D-21, U-09, U-10).
// Le web ne décide ni de l'expiration ni du statut : il lit `expired`, `expiresAt` et `status` de l'API.

export type ExportKindView = "rgpd" | "monthly";
export type ExportTone = "neutral" | "success" | "danger";

export interface ExportStatusView {
  label: string;
  tone: ExportTone;
  spinning: boolean;
  canDownload: boolean;
  issue: string | null;
}

export interface FailedMonthlyBanner {
  periodLabel: string;
}

/** Rafraîchissement de la liste tant qu'un export est en cours (U-09, T-04-85). */
export const EXPORTS_REFETCH_MS = 5000;

const PERIOD_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const BYTES_PER_UNIT = 1024;
const SIZE_UNITS = ["o", "Ko", "Mo", "Go"] as const;
const VOWEL_START = /^[aeiouyhàâéèêëîïôöûü]/i;

const monthFormat = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });

/** « 2026-11 » -> « novembre 2026 ». Une valeur qui n'est pas AAAA-MM est renvoyée telle quelle. */
export function periodLabel(period: string): string {
  const match = PERIOD_PATTERN.exec(period);
  if (!match) return period;
  return monthFormat.format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)));
}

/** « octobre 2026 » -> « d'octobre 2026 », « novembre 2026 » -> « de novembre 2026 » (élision devant une voyelle). */
export function withDe(label: string): string {
  return VOWEL_START.test(label) ? `d'${label}` : `de ${label}`;
}

/** Taille lisible en unités françaises (o, Ko, Mo, Go), virgule décimale ; null sans taille. */
export function formatFileSize(bytes: number | null): string | null {
  if (bytes === null) return null;
  let value = bytes;
  let unit = 0;
  while (value >= BYTES_PER_UNIT && unit < SIZE_UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unit += 1;
  }
  const rounded = unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${String(rounded).replace(".", ",")} ${SIZE_UNITS[unit]}`;
}

/** PENDING ou RUNNING. */
export function isExportInProgress(dto: OrgExportDto): boolean {
  return dto.status === "PENDING" || dto.status === "RUNNING";
}

const RGPD_FAILED = "L'export a échoué. Demandez-en un nouveau.";

function rgpdFailureIssue(errorCode: string | null): string {
  if (errorCode === "TIMED_OUT") return "L'export a pris trop de temps et a été arrêté. Demandez-en un nouveau.";
  if (errorCode === "INTERRUPTED") return "L'export a été interrompu. Demandez-en un nouveau.";
  return RGPD_FAILED;
}

function monthlyFailureIssue(errorCode: string | null, label: string): string {
  const of = withDe(label);
  switch (errorCode) {
    case "TIMED_OUT":
      return `L'export ${of} a pris trop de temps. Aucun email n'a été envoyé. Relancez-le ci-dessus.`;
    case "INTERRUPTED":
      return `L'export ${of} a été interrompu. Aucun email n'a été envoyé. Relancez-le ci-dessus.`;
    case "MAIL_FAILED":
      return `L'envoi de l'email ${of} a échoué. Relancez l'export ci-dessus.`;
    case "NO_RECIPIENT":
      return `L'export ${of} n'a pas pu être envoyé : aucun propriétaire n'a d'adresse email.`;
    default:
      return `L'export ${of} a échoué. Aucun email n'a été envoyé. Relancez-le ci-dessus.`;
  }
}

function monthLabelOf(dto: OrgExportDto): string {
  return dto.period ? periodLabel(dto.period) : "du mois";
}

function monthlyDoneLabel(dto: OrgExportDto): string {
  return dto.delivery === "LINK" ? "Lien envoyé" : "Envoyé";
}

/** Libellé, teinte, téléchargement et phrase d'issue d'une ligne d'export (copies de l'UI-SPEC, Surface 7). */
export function exportStatusView(dto: OrgExportDto, kind: ExportKindView): ExportStatusView {
  if (isExportInProgress(dto)) {
    return { label: "En préparation", tone: "neutral", spinning: true, canDownload: false, issue: null };
  }

  if (dto.status === "FAILED") {
    const issue =
      kind === "rgpd" ? rgpdFailureIssue(dto.errorCode) : monthlyFailureIssue(dto.errorCode, monthLabelOf(dto));
    return { label: "Échec", tone: "danger", spinning: false, canDownload: false, issue };
  }

  if (kind === "rgpd") {
    if (dto.expired) {
      return {
        label: "Expiré",
        tone: "neutral",
        spinning: false,
        canDownload: false,
        issue: "Cet export a expiré. Demandez-en un nouveau.",
      };
    }
    return { label: "Prêt", tone: "success", spinning: false, canDownload: true, issue: null };
  }

  const label = monthlyDoneLabel(dto);
  if (dto.expired) {
    const of = withDe(monthLabelOf(dto));
    return {
      label,
      tone: "success",
      spinning: false,
      canDownload: false,
      issue: `L'archive ${of} n'est plus téléchargeable. Relancez l'export ci-dessus pour en obtenir une nouvelle.`,
    };
  }
  return { label, tone: "success", spinning: false, canDownload: true, issue: null };
}

/** 5 s tant qu'un export RGPD ou mensuel est en cours, sinon `false` (le rafraîchissement s'arrête). */
export function exportsRefetchInterval(list: OrgExportListDto | undefined): number | false {
  if (!list) return false;
  return [...list.rgpd, ...list.invoices].some(isExportInProgress) ? EXPORTS_REFETCH_MS : false;
}

/** Annonce lecteur d'écran quand un export RGPD en cours se termine entre deux lectures de la liste (U-09). */
export function completionAnnouncement(
  previous: readonly OrgExportDto[] | undefined,
  next: readonly OrgExportDto[],
): string | null {
  if (!previous) return null;
  const wasInProgress = new Set(previous.filter(isExportInProgress).map((dto) => dto.id));
  const finished = next.filter((dto) => wasInProgress.has(dto.id) && !isExportInProgress(dto));
  if (finished.some((dto) => dto.status === "FAILED")) return "L'export a échoué.";
  if (finished.length > 0) return "Export prêt.";
  return null;
}

/** Bandeau global : la dernière période exportée est en échec (une relance en cours ou réussie le retire). */
export function failedMonthlyBanner(list: OrgExportListDto): FailedMonthlyBanner | null {
  let latest: OrgExportDto | null = null;
  for (const dto of list.invoices) {
    if (dto.period === null) continue;
    if (latest === null || (latest.period !== null && dto.period > latest.period)) latest = dto;
  }
  if (latest === null || latest.period === null || latest.status !== "FAILED") return null;
  return { periodLabel: periodLabel(latest.period) };
}

// Codes d'erreur de l'API d'export (plans 13 et 18). Le web ne propage jamais le message du serveur.
const SMTP_NOT_CONFIGURED = "SMTP_NOT_CONFIGURED";
const EXPORT_IN_PROGRESS = "EXPORT_IN_PROGRESS";
const PERIOD_INVALID = "PERIOD_INVALID";

const SMTP_MESSAGE = "L'export mensuel nécessite l'envoi d'emails, non configuré sur cette instance.";

function apiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError) || typeof error.body !== "object" || error.body === null) return null;
  const { code } = error.body as { code?: unknown };
  return typeof code === "string" ? code : null;
}

/** 409 EXPORT_IN_PROGRESS : un export est déjà en préparation, l'état de la liste suffit à le dire. */
export function isExportInProgressError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && apiErrorCode(error) === EXPORT_IN_PROGRESS;
}

/** Phrase du toast d'échec de la demande d'export RGPD. */
export const REQUEST_EXPORT_ERROR = "Impossible de demander l'export. Réessayez.";

/** Phrase du toast d'échec de l'activation ou de la désactivation de l'export mensuel. */
export function setMonthlyErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 409 && apiErrorCode(error) === SMTP_NOT_CONFIGURED) {
    return SMTP_MESSAGE;
  }
  return "Impossible de modifier l'export mensuel. Réessayez.";
}

/** Phrase du toast d'échec de la relance d'un mois (UI-SPEC pour le cas général, une phrase par code connu). */
export function rerunErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const code = apiErrorCode(error);
    if (error.status === 409 && code === SMTP_NOT_CONFIGURED) return SMTP_MESSAGE;
    if (error.status === 409 && code === EXPORT_IN_PROGRESS) return "Un export de ce mois est déjà en préparation.";
    if (error.status === 400 && code === PERIOD_INVALID) return "Ce mois ne peut pas être relancé.";
  }
  return "Impossible de relancer l'export. Réessayez.";
}
