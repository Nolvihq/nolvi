import { z } from "zod";
import {
  PROJECT_STATUS_VALUES,
  type PaymentDto,
  type ProjectDto,
  type ProjectStatus,
  type TaskDto,
} from "@kessel/shared";
import { toApiDecimal } from "@/entities/invoice/compose";
import { INVOICES_KEY } from "@/entities/invoice/keys";
import { PROFITABILITY_KEY } from "@/entities/profitability/api";
import { i18n } from "@/shared/i18n";
import { TIME_ENTRIES_KEY } from "@/entities/time-entry/api";

// Modèle de l'entité Project côté web (couche `entities`).
//
// Le TYPE vient du contrat partagé @kessel/shared (source de vérité unique — anti-drift front/back).
// `Project` est un alias de `ProjectDto`. Le SCHÉMA de validation est un miroir zod de
// `UpdateProjectStatusInput` (le web utilise zod, jamais class-validator). Validation web = UX +
// défense en profondeur ; la frontière d'autorité reste le DTO serveur (T-2-input).

export type Project = ProjectDto;
export type Task = TaskDto;
export type { PaymentDto };
export { PROJECT_STATUS_VALUES, type ProjectStatus };

// projectStatusFormSchema : miroir du contrat serveur UpdateProjectStatusInput.
// Valide les 3 valeurs de l'enum ProjectStatus — rejette tout autre statut (ex: "ARCHIVED", "").
export const projectStatusFormSchema = z.object({
  status: z.enum(PROJECT_STATUS_VALUES as [ProjectStatus, ...ProjectStatus[]]),
});

export type ProjectStatusFormValues = z.output<typeof projectStatusFormSchema>;

// --- Taux horaire du projet (D-01, D-04, D-05, D-18) -------------------------------------------------
// Le taux reste une chaîne Decimal de bout en bout : jamais de Number, le serveur est l'autorité.

// Référence française figée, lue par model.spec.ts : le texte affiché vient de projects:hourly_rate.invalid, résolu à
// l'appel dans parseHourlyRate (une constante de module resterait figée dans la langue du chargement).
export const HOURLY_RATE_INVALID_MESSAGE =
  "Taux invalide : saisissez un montant en euros, 2 décimales maximum."; // i18n-ignore: référence FR lue par la spec
const HOURLY_RATE_PATTERN = /^\d{1,7}(\.\d{1,2})?$/;
const ZERO_RATE_PATTERN = /^0+(\.0+)?$/;

export type HourlyRateParseResult = { ok: true; value: string } | { ok: false; error: string };

export function parseHourlyRate(raw: string): HourlyRateParseResult {
  const value = toApiDecimal(raw);
  if (!HOURLY_RATE_PATTERN.test(value)) return { ok: false, error: i18n.t("projects:hourly_rate.invalid") };
  return { ok: true, value };
}

export function isHourlyRateUndefined(rate: string): boolean {
  return ZERO_RATE_PATTERN.test(rate.trim());
}

export function hourlyRateSuccessMessage(previous: string, next: string): string {
  return isHourlyRateUndefined(previous) && !isHourlyRateUndefined(next)
    ? i18n.t("projects:hourly_rate.saved_backfill")
    : i18n.t("projects:hourly_rate.saved");
}

// Compare deux taux sur la chaîne (zéros de tête et décimales de fin ignorés) : « 120 » = « 120.00 ».
function canonicalRate(rate: string): string {
  const [int = "", frac = ""] = toApiDecimal(rate).split(".");
  const intPart = int.replace(/^0+(?=\d)/, "");
  const fracPart = frac.replace(/0+$/, "");
  return fracPart === "" ? intPart : `${intPart}.${fracPart}`;
}

export function isHourlyRateUnchanged(current: string, input: string): boolean {
  return canonicalRate(current) === canonicalRate(input);
}

export const PROJECT_TIME_AGGREGATE_KEY = (projectId: string) =>
  ["time-entries", "aggregate", { projectId }] as const;

// Changer le taux rétro-valorise les saisies non facturées à 0 € (D-04) : projets, agrégat, rentabilité,
// saisies et factures (dont le pool facturable, préfixe ["invoices"]) sont à rafraîchir (D-17).
export function HOURLY_RATE_INVALIDATES(projectId: string): readonly (readonly unknown[])[] {
  return [
    ["projects"],
    ["project", projectId],
    ["time-entries", "aggregate"],
    PROFITABILITY_KEY,
    TIME_ENTRIES_KEY,
    INVOICES_KEY,
  ];
}
