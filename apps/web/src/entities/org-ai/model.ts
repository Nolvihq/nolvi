import { ACCOUNT_ERROR_CODE, type OrgAiSettingsDto, type QuotaExceededBody } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";

// Libellés de quota et état des points d'entrée IA (04-UI-SPEC Surface 6, D-11, D-26).
// Le web ne calcule jamais un quota ni une date de remise à zéro : il met en forme `usage` et `resetAt` de l'API.

const PARIS_TIME_ZONE = "Europe/Paris";
const PERCENT_MAX = 100;

const resetDateFormat = new Intl.DateTimeFormat("fr-FR", {
  timeZone: PARIS_TIME_ZONE,
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** « 1er décembre 2026 » : date de remise à zéro en heure de Paris, « 1er » pour le premier jour. */
export function formatResetDate(iso: string): string {
  const parts = resetDateFormat.formatToParts(new Date(iso));
  const pick = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  const day = pick("day") === "1" ? "1er" : pick("day");
  return `${day} ${pick("month")} ${pick("year")}`;
}

export interface QuotaLine {
  used: number;
  limit: number | null;
}

export type QuotaLineView =
  | { kind: "unlimited"; used: number }
  | { kind: "limited"; used: number; max: number; percent: number; reached: boolean };

export function quotaLineView(line: QuotaLine): QuotaLineView {
  if (line.limit === null) return { kind: "unlimited", used: line.used };
  const reached = line.used >= line.limit;
  const percent = line.limit === 0 ? PERCENT_MAX : Math.min(PERCENT_MAX, Math.round((line.used / line.limit) * PERCENT_MAX));
  return { kind: "limited", used: line.used, max: line.limit, percent, reached };
}

export type AiEntryState =
  | "enabled"
  | "quota-reached"
  | "disabled-owner"
  | "disabled-member"
  | "not-configured"
  | "unknown";

/** IA coupée pour l'org : les boutons de génération sont désactivés. */
export function isAiDisabledState(state: AiEntryState): boolean {
  return state === "disabled-owner" || state === "disabled-member";
}

export function aiEntryState(settings: OrgAiSettingsDto | undefined, isOwner: boolean): AiEntryState {
  if (!settings) return "unknown";
  if (!settings.configured) return "not-configured";
  if (!settings.enabled) return isOwner ? "disabled-owner" : "disabled-member";
  const ai = quotaLineView(settings.usage.ai);
  if (ai.kind === "limited" && ai.reached) return "quota-reached";
  return "enabled";
}

export interface QuotaInfo {
  used: number;
  limit: number;
  resetAt: string;
}

export function aiQuotaMessage({ used, limit, resetAt }: QuotaInfo): string {
  return `Quota IA du mois atteint (${used}/${limit}), remis à zéro le ${formatResetDate(resetAt)}. Vous pouvez toujours rédiger la proposition à la main.`;
}

export function pdfQuotaMessage({ used, limit, resetAt }: QuotaInfo): string {
  return `Quota de PDF du mois atteint (${used}/${limit}), remis à zéro le ${formatResetDate(resetAt)}.`;
}

function errorBodyCode(error: unknown): { status: number; body: Record<string, unknown> } | null {
  if (!(error instanceof ApiError)) return null;
  if (typeof error.body !== "object" || error.body === null) return null;
  return { status: error.status, body: error.body as Record<string, unknown> };
}

/** Corps `QUOTA_EXCEEDED` (HTTP 429) d'une erreur d'API, ou null. Le corps vient du serveur : champs revalidés, `message` volontairement écarté. */
export function quotaExceededBody(error: unknown): Omit<QuotaExceededBody, "message"> | null {
  const parsed = errorBodyCode(error);
  if (!parsed || parsed.status !== 429) return null;
  const { code, kind, used, limit, resetAt } = parsed.body;
  const isValid =
    code === ACCOUNT_ERROR_CODE.QUOTA_EXCEEDED &&
    (kind === "AI" || kind === "PDF") &&
    typeof used === "number" &&
    typeof limit === "number" &&
    typeof resetAt === "string" &&
    !Number.isNaN(new Date(resetAt).getTime());
  if (!isValid) return null;
  return { code, kind, used, limit, resetAt };
}

const PDF_EXPORT_FAILED_MESSAGE = "Impossible de générer le PDF. Réessayez.";

/** Message du toast d'échec d'export PDF de proposition : quota de PDF atteint (D-11) ou message générique. */
export function pdfExportErrorMessage(error: unknown): string {
  const quota = quotaExceededBody(error);
  return quota?.kind === "PDF" ? pdfQuotaMessage(quota) : PDF_EXPORT_FAILED_MESSAGE;
}

/** `AI_DISABLED_FOR_ORG` (HTTP 403) : l'IA a été coupée pour l'org alors que l'état local l'ignorait. */
export function isAiDisabledForOrg(error: unknown): boolean {
  const parsed = errorBodyCode(error);
  return parsed?.status === 403 && parsed.body.code === ACCOUNT_ERROR_CODE.AI_DISABLED_FOR_ORG;
}

export interface ModelStatusBadge {
  label: string;
  className: string;
}

const MODEL_BADGES: Record<NonNullable<OrgAiSettingsDto["modelStatus"]>, ModelStatusBadge> = {
  tested: { label: "Testé par le projet", className: "bg-green-100 text-green-700" },
  // Étiquette factuelle et neutre : « non testé » n'est ni un avertissement ni une erreur (D-14).
  untested: { label: "Non testé", className: "bg-slate-100 text-slate-700" },
};

/** Pastille du statut de modèle (D-14, D-15). Pilotée uniquement par `modelStatus` de l'API : jamais déduite d'un nom. */
export function modelStatusBadge(status: OrgAiSettingsDto["modelStatus"]): ModelStatusBadge | null {
  return status === null ? null : MODEL_BADGES[status];
}

/** Notice « non testé » de la page IA & quotas : IA configurée et modèle non testé uniquement. */
export function shouldShowUntestedNotice(settings: OrgAiSettingsDto | undefined): boolean {
  return settings?.configured === true && settings.modelStatus === "untested";
}
