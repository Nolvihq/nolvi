import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { i18n, toAppLanguage } from "@/shared/i18n";
import { formatNumber, intlLocale } from "@/shared/lib/format";

// Exports de l'organisation (RGPD-01, RGPD-04, 04-UI-SPEC Surface 7 et 9, D-19 à D-21, U-09, U-10).
// Le web ne décide ni de l'expiration ni du statut : il lit `expired`, `expiresAt` et `status` de l'API.
// Tous les textes sont lus à l'appel dans la langue active (I18N-01) : aucune constante de module ne les fige.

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
const VOWEL_START = /^[aeiouyhàâéèêëîïôöûü]/i;

// Unités lues à l'appel : o, Ko, Mo, Go en français ; B, KB, MB, GB en anglais.
const SIZE_UNITS: readonly (() => string)[] = [
  () => i18n.t("settings-data:exports.size.b"),
  () => i18n.t("settings-data:exports.size.kb"),
  () => i18n.t("settings-data:exports.size.mb"),
  () => i18n.t("settings-data:exports.size.gb"),
];

// Un formateur par locale, construit à l'appel : le cache est indexé par locale, jamais figé dans une langue.
const monthFormatCache = new Map<string, Intl.DateTimeFormat>();

function monthFormat(): Intl.DateTimeFormat {
  const locale = intlLocale(toAppLanguage(i18n.language));
  let formatter = monthFormatCache.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" });
    monthFormatCache.set(locale, formatter);
  }
  return formatter;
}

/** « 2026-11 » -> « novembre 2026 » (« November 2026 » en anglais). Une valeur qui n'est pas AAAA-MM est renvoyée telle quelle. */
export function periodLabel(period: string): string {
  const match = PERIOD_PATTERN.exec(period);
  if (!match) return period;
  return monthFormat().format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)));
}

/**
 * « octobre 2026 » -> « d'octobre 2026 », « novembre 2026 » -> « de novembre 2026 » (élision devant une voyelle) ;
 * en anglais « of October 2026 » dans les deux cas.
 */
export function withDe(label: string): string {
  return VOWEL_START.test(label)
    ? i18n.t("settings-data:exports.of_elided", { label })
    : i18n.t("settings-data:exports.of", { label });
}

/** Taille lisible dans l'unité de la langue active, séparateur décimal de la locale, sans groupement ; null sans taille. */
export function formatFileSize(bytes: number | null): string | null {
  if (bytes === null) return null;
  let value = bytes;
  let unit = 0;
  while (value >= BYTES_PER_UNIT && unit < SIZE_UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unit += 1;
  }
  const rounded = unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  const unitLabel = SIZE_UNITS[unit];
  const amount = formatNumber(rounded, { maximumFractionDigits: 1, useGrouping: false });
  return unitLabel ? `${amount} ${unitLabel()}` : amount;
}

/** PENDING ou RUNNING. */
export function isExportInProgress(dto: OrgExportDto): boolean {
  return dto.status === "PENDING" || dto.status === "RUNNING";
}

function rgpdFailureIssue(errorCode: string | null): string {
  if (errorCode === "TIMED_OUT") return i18n.t("settings-data:exports.rgpd_issue.timed_out");
  if (errorCode === "INTERRUPTED") return i18n.t("settings-data:exports.rgpd_issue.interrupted");
  return i18n.t("settings-data:exports.rgpd_issue.failed");
}

function monthlyFailureIssue(errorCode: string | null, label: string): string {
  const period = withDe(label);
  switch (errorCode) {
    case "TIMED_OUT":
      return i18n.t("settings-data:exports.monthly_issue.timed_out", { period });
    case "INTERRUPTED":
      return i18n.t("settings-data:exports.monthly_issue.interrupted", { period });
    case "MAIL_FAILED":
      return i18n.t("settings-data:exports.monthly_issue.mail_failed", { period });
    case "NO_RECIPIENT":
      return i18n.t("settings-data:exports.monthly_issue.no_recipient", { period });
    default:
      return i18n.t("settings-data:exports.monthly_issue.failed", { period });
  }
}

function monthLabelOf(dto: OrgExportDto): string {
  return dto.period ? periodLabel(dto.period) : i18n.t("settings-data:exports.this_month");
}

function monthlyDoneLabel(dto: OrgExportDto): string {
  return dto.delivery === "LINK"
    ? i18n.t("settings-data:exports.status.link_sent")
    : i18n.t("settings-data:exports.status.sent");
}

/** Libellé, teinte, téléchargement et phrase d'issue d'une ligne d'export (copies de l'UI-SPEC, Surface 7). */
export function exportStatusView(dto: OrgExportDto, kind: ExportKindView): ExportStatusView {
  if (isExportInProgress(dto)) {
    return {
      label: i18n.t("settings-data:exports.status.preparing"),
      tone: "neutral",
      spinning: true,
      canDownload: false,
      issue: null,
    };
  }

  if (dto.status === "FAILED") {
    const issue =
      kind === "rgpd" ? rgpdFailureIssue(dto.errorCode) : monthlyFailureIssue(dto.errorCode, monthLabelOf(dto));
    return {
      label: i18n.t("settings-data:exports.status.failed"),
      tone: "danger",
      spinning: false,
      canDownload: false,
      issue,
    };
  }

  if (kind === "rgpd") {
    if (dto.expired) {
      return {
        label: i18n.t("settings-data:exports.status.expired"),
        tone: "neutral",
        spinning: false,
        canDownload: false,
        issue: i18n.t("settings-data:exports.expired_issue"),
      };
    }
    return {
      label: i18n.t("settings-data:exports.status.ready"),
      tone: "success",
      spinning: false,
      canDownload: true,
      issue: null,
    };
  }

  const label = monthlyDoneLabel(dto);
  if (dto.expired) {
    const period = withDe(monthLabelOf(dto));
    return {
      label,
      tone: "success",
      spinning: false,
      canDownload: false,
      issue: i18n.t("settings-data:exports.monthly_issue.archive_expired", { period }),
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
  if (finished.some((dto) => dto.status === "FAILED")) return i18n.t("settings-data:exports.announce.failed");
  if (finished.length > 0) return i18n.t("settings-data:exports.announce.ready");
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

function smtpMessage(): string {
  return i18n.t("settings-data:exports.errors.smtp");
}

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
export function requestExportErrorMessage(): string {
  return i18n.t("settings-data:exports.errors.request");
}

/** Phrase du toast d'échec de l'activation ou de la désactivation de l'export mensuel. */
export function setMonthlyErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 409 && apiErrorCode(error) === SMTP_NOT_CONFIGURED) {
    return smtpMessage();
  }
  return i18n.t("settings-data:exports.errors.set_monthly");
}

/** Phrase du toast d'échec de la relance d'un mois (UI-SPEC pour le cas général, une phrase par code connu). */
export function rerunErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const code = apiErrorCode(error);
    if (error.status === 409 && code === SMTP_NOT_CONFIGURED) return smtpMessage();
    if (error.status === 409 && code === EXPORT_IN_PROGRESS) {
      return i18n.t("settings-data:exports.errors.rerun_in_progress");
    }
    if (error.status === 400 && code === PERIOD_INVALID) return i18n.t("settings-data:exports.errors.rerun_invalid");
  }
  return i18n.t("settings-data:exports.errors.rerun");
}
