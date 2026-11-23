// @kessel/shared/contracts/instance-config — Configuration d'instance pure (v1.3 Phase 4).
//
// TypeScript PUR : aucun accès à `process`, aucune dépendance Node (importé aussi par le web).
// L'environnement est passé en argument ; l'API l'a déjà validé par Joi au démarrage, donc la
// résolution reste tolérante : une valeur invalide retombe sur le défaut du mode.

import { ORG_TIMEZONE } from "./profitability";
import { AI_PROVIDER_KINDS, modelTestStatus, type AiProviderKind, type ModelTestStatus } from "./validated-models";

export type SignupMode = "closed" | "open";

export const DEFAULT_LEGAL_VERSION = "2026-11-20";
export const OPEN_MODE_DEFAULT_QUOTAS = { ai: 20, pdf: 50 } as const;
export const DEFAULT_EXPORT_TTL_DAYS = 7;
export const VERIFICATION_LINK_TTL_SECONDS = 86_400;
export const RESET_LINK_TTL_SECONDS = 3_600;
export const DELETION_EXPORT_MAX_AGE_HOURS = 24;
export const AI_PROVIDER_NAME = "Anthropic";
export const DEFAULT_AI_MODEL = "claude-sonnet-4-6";

const MIN_EXPORT_TTL_DAYS = 1;
const MAX_EXPORT_TTL_DAYS = 30;
const MONTHS_PER_YEAR = 12;
const PARIS_UTC_OFFSETS_HOURS = [1, 2] as const;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

// === Code d'installation (sans 0, O, 1, I, L : lisible à voix haute) ===

export const INSTALL_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const INSTALL_CODE_LENGTH = 8;
const INSTALL_CODE_GROUP = 4;

/** Majuscules, espaces et tirets retirés. */
export function normalizeInstallCode(input: string): string {
  return input.replace(/[\s-]/g, "").toUpperCase();
}

/** `ABCDEFGH` devient `ABCD-EFGH`. */
export function formatInstallCode(code: string): string {
  return `${code.slice(0, INSTALL_CODE_GROUP)}-${code.slice(INSTALL_CODE_GROUP)}`;
}

// === Valeur d'env réellement configurée ===

/** Faux si vide ou blanc, ou si la valeur est un placeholder de `.env.example`. */
export function isConfiguredValue(value: string | null | undefined): boolean {
  const trimmed = (value ?? "").trim().toLowerCase();
  if (trimmed === "") return false;
  if (trimmed.startsWith("changeme") || trimmed.startsWith("change-me")) return false;
  if (trimmed.endsWith("_xxx") || trimmed === "xxx") return false;
  return true;
}

// === Périodes de quota : mois civil de Paris ===

interface ParisParts {
  year: number;
  month: number;
  day: number;
  hour: number;
}

const parisFormatter = new Intl.DateTimeFormat("fr-FR", {
  timeZone: ORG_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

function parisParts(instant: Date): ParisParts {
  const parts = parisFormatter.formatToParts(instant);
  const read = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return { year: read("year"), month: read("month"), day: read("day"), hour: read("hour") };
}

function formatPeriod(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function parsePeriod(period: string): { year: number; month: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  const month = match ? Number(match[2]) : 0;
  if (!match || month < 1 || month > MONTHS_PER_YEAR) {
    throw new Error(`Période invalide : ${period} (attendu AAAA-MM).`);
  }
  return { year: Number(match[1]), month };
}

/** Instant UTC de minuit Paris le 1er du mois : l'écart de fuseau du jour est +1 h ou +2 h. */
function parisMonthStart(year: number, month: number): Date {
  for (const offset of PARIS_UTC_OFFSETS_HOURS) {
    const candidate = new Date(Date.UTC(year, month - 1, 1, -offset));
    const parts = parisParts(candidate);
    if (parts.day === 1 && parts.hour === 0) return candidate;
  }
  throw new Error(`Minuit Paris introuvable pour ${formatPeriod(year, month)}.`);
}

function nextMonth(year: number, month: number): { year: number; month: number } {
  return month === MONTHS_PER_YEAR ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

/** Période de quota `AAAA-MM` de l'instant donné, à l'heure de Paris. */
export function quotaPeriod(now: Date): string {
  const { year, month } = parisParts(now);
  return formatPeriod(year, month);
}

/** Mois précédent (`AAAA-MM`) à l'heure de Paris. */
export function previousParisMonth(now: Date): string {
  const { year, month } = parisParts(now);
  return month === 1 ? formatPeriod(year - 1, MONTHS_PER_YEAR) : formatPeriod(year, month - 1);
}

/** Bornes UTC du mois de Paris : `start` inclusif, `end` exclusif. */
export function parisMonthRange(period: string): { start: Date; end: Date } {
  const { year, month } = parsePeriod(period);
  const next = nextMonth(year, month);
  return { start: parisMonthStart(year, month), end: parisMonthStart(next.year, next.month) };
}

/** ISO du 1er du mois suivant, 00:00 Paris : remise à zéro du quota de la période. */
export function quotaResetAt(period: string): string {
  return parisMonthRange(period).end.toISOString();
}

// === Config d'instance ===

export type ProcessorKey = "hosting" | "smtp" | "stripe" | "ai";
export type ProcessorEnv = Record<ProcessorKey, { name: string | null; country: string | null; role: string | null }>;

export interface InstanceConfig {
  signupMode: SignupMode;
  smtpConfigured: boolean;
  stripeConfigured: boolean;
  aiConfigured: boolean;
  captchaEnabled: boolean;
  legalVersions: { terms: string; privacy: string };
  legalFiles: { terms: string | null; privacy: string | null };
  quotas: { ai: number | null; pdf: number | null };
  exportTtlDays: number;
  publicUrlIsLocal: boolean;
  ai: {
    kind: AiProviderKind | null;
    provider: string | null;
    model: string | null;
    region: string | null;
    modelStatus: ModelTestStatus | null;
  };
  processors: ProcessorEnv;
}

type Env = Record<string, string | undefined>;

function nonBlank(value: string | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? null : trimmed;
}

function parseInteger(value: string | undefined): number | null {
  const trimmed = nonBlank(value);
  return trimmed !== null && /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

function resolveQuota(value: string | undefined, fallback: number | null): number | null {
  return parseInteger(value) ?? fallback;
}

function resolveExportTtlDays(value: string | undefined): number {
  const days = parseInteger(value);
  return days !== null && days >= MIN_EXPORT_TTL_DAYS && days <= MAX_EXPORT_TTL_DAYS ? days : DEFAULT_EXPORT_TTL_DAYS;
}

function isLocalUrl(value: string | undefined): boolean {
  const raw = nonBlank(value);
  if (raw === null) return false;
  try {
    return LOCAL_HOSTS.has(new URL(raw).hostname.toLowerCase());
  } catch {
    return false;
  }
}

// === Fournisseur d'IA déclaré (D-12) : aucun défaut, ni fournisseur ni modèle ===

export interface AiProviderSettings {
  kind: AiProviderKind;
  model: string;
  baseUrl: string | null;
  awsRegion: string | null;
}

function parseAiProviderKind(value: string | undefined): AiProviderKind | null {
  const wanted = nonBlank(value);
  return AI_PROVIDER_KINDS.find((kind) => kind === wanted) ?? null;
}

/** Noms des variables manquantes pour le fournisseur déclaré ; `[]` si AI_PROVIDER est vide ou inconnu. */
export function missingAiProviderVars(env: Env): string[] {
  const kind = parseAiProviderKind(env.AI_PROVIDER);
  if (kind === null) return [];
  const missing: string[] = [];
  if (nonBlank(env.KESSEL_AI_MODEL) === null) missing.push("KESSEL_AI_MODEL");
  if (kind === "anthropic" && !isConfiguredValue(env.ANTHROPIC_API_KEY)) missing.push("ANTHROPIC_API_KEY");
  if (kind === "openai-compatible" && nonBlank(env.AI_BASE_URL) === null) missing.push("AI_BASE_URL");
  if (kind === "bedrock" && nonBlank(env.AI_AWS_REGION) === null) missing.push("AI_AWS_REGION");
  return missing;
}

/** Réglages du fournisseur déclaré ; null si AI_PROVIDER est vide, inconnu ou incomplet. */
export function resolveAiProviderSettings(env: Env): AiProviderSettings | null {
  const kind = parseAiProviderKind(env.AI_PROVIDER);
  const model = nonBlank(env.KESSEL_AI_MODEL);
  if (kind === null || model === null || missingAiProviderVars(env).length > 0) return null;
  return { kind, model, baseUrl: nonBlank(env.AI_BASE_URL), awsRegion: nonBlank(env.AI_AWS_REGION) };
}

// Pays et région déclarés par l'admin ; rien n'est déduit de l'URL du fournisseur (D-17).
function resolveAiRegion(env: Env): string | null {
  const parts = [nonBlank(env.PROCESSOR_AI_COUNTRY), nonBlank(env.PROCESSOR_AI_REGION)].filter(
    (part): part is string => part !== null,
  );
  return parts.length === 0 ? null : parts.join(", ");
}

function resolveAiInfo(env: Env, settings: AiProviderSettings | null): InstanceConfig["ai"] {
  if (settings === null) return { kind: null, provider: null, model: null, region: null, modelStatus: null };
  return {
    kind: settings.kind,
    provider: nonBlank(env.PROCESSOR_AI_NAME) ?? settings.kind,
    model: settings.model,
    region: resolveAiRegion(env),
    modelStatus: modelTestStatus(settings.kind, settings.model),
  };
}

function resolveProcessor(env: Env, key: ProcessorKey): ProcessorEnv[ProcessorKey] {
  const prefix = `PROCESSOR_${key.toUpperCase()}`;
  return {
    name: nonBlank(env[`${prefix}_NAME`]),
    country: nonBlank(env[`${prefix}_COUNTRY`]),
    role: nonBlank(env[`${prefix}_ROLE`]),
  };
}

export function resolveInstanceConfig(env: Env): InstanceConfig {
  const signupMode: SignupMode = nonBlank(env.SIGNUP_MODE)?.toLowerCase() === "open" ? "open" : "closed";
  const isOpen = signupMode === "open";
  const captcha = nonBlank(env.CAPTCHA_ENABLED)?.toLowerCase();
  const aiSettings = resolveAiProviderSettings(env);

  return {
    signupMode,
    smtpConfigured: nonBlank(env.SMTP_HOST) !== null,
    stripeConfigured: isConfiguredValue(env.STRIPE_SECRET_KEY) && isConfiguredValue(env.STRIPE_WEBHOOK_SECRET),
    aiConfigured: aiSettings !== null,
    captchaEnabled: captcha === "true" || captcha === "1",
    legalVersions: {
      terms: nonBlank(env.LEGAL_TERMS_VERSION) ?? DEFAULT_LEGAL_VERSION,
      privacy: nonBlank(env.LEGAL_PRIVACY_VERSION) ?? DEFAULT_LEGAL_VERSION,
    },
    legalFiles: { terms: nonBlank(env.LEGAL_TERMS_FILE), privacy: nonBlank(env.LEGAL_PRIVACY_FILE) },
    quotas: {
      ai: resolveQuota(env.QUOTA_AI_PER_MONTH, isOpen ? OPEN_MODE_DEFAULT_QUOTAS.ai : null),
      pdf: resolveQuota(env.QUOTA_PDF_PER_MONTH, isOpen ? OPEN_MODE_DEFAULT_QUOTAS.pdf : null),
    },
    exportTtlDays: resolveExportTtlDays(env.EXPORT_TTL_DAYS),
    publicUrlIsLocal: isLocalUrl(env.BETTER_AUTH_URL),
    ai: resolveAiInfo(env, aiSettings),
    processors: {
      hosting: resolveProcessor(env, "hosting"),
      smtp: resolveProcessor(env, "smtp"),
      stripe: resolveProcessor(env, "stripe"),
      ai: resolveProcessor(env, "ai"),
    },
  };
}
