import type { OrgAiSettingsDto } from "@kessel/shared";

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

export function aiEntryState(settings: OrgAiSettingsDto | undefined, isOwner: boolean): AiEntryState {
  if (!settings) return "unknown";
  if (!settings.configured) return "not-configured";
  if (!settings.enabled) return isOwner ? "disabled-owner" : "disabled-member";
  const ai = quotaLineView(settings.usage.ai);
  if (ai.kind === "limited" && ai.reached) return "quota-reached";
  return "enabled";
}
