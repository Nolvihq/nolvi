import { z } from "zod";
import { MAX_WEEKLY_CAPACITY_HOURS } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { EM_DASH, formatNumber } from "@/shared/lib/format";

// Modèle de l'entité Rentabilité côté web (couche `entities`) : formatage dans la langue active et validation du profil membre.
//
// Les montants arrivent de l'API en chaînes décimales. `Number()` n'est utilisé ici que pour l'AFFICHAGE
// (Intl) — jamais pour sommer ou comparer des montants (règle projet, 04-UI-SPEC §Interaction & State).

export { EM_DASH };

const MINUTES_PER_HOUR = 60;

// Les formateurs Intl viennent de shared/lib/format (construits à l'appel, selon la langue active). Le signe moins reste
// le tiret ASCII du formateur Intl : ce module n'impose pas le moins typographique, contrairement à formatEur partagé.
export function formatEur(amount: string | null): string {
  return amount === null ? EM_DASH : formatNumber(Number(amount), { style: "currency", currency: "EUR" });
}

export function formatHoursFromMinutes(minutes: number): string {
  return i18n.t("profitability:format.hours", {
    value: formatNumber(minutes / MINUTES_PER_HOUR, { maximumFractionDigits: 1 }),
  });
}

export function formatPct(pct: string | null): string {
  return pct === null
    ? EM_DASH
    : i18n.t("profitability:format.pct", {
        value: formatNumber(Number(pct), { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      });
}

// Opération sur la chaîne (pas de Date) : évite tout décalage de fuseau sur une date calendaire.
// JJ/MM/AAAA se lit pareil en fr et en en-GB : aucune version par langue.
export function formatDateFr(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${day}/${month}/${year}`;
}

// 403 = accès réservé owner (D-14) : issue normale, pas une erreur à afficher.
export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

// Pas de nouvel essai sur 400 (fenêtre invalide) ni 403 (accès réservé owner) : l'issue est déterministe.
// Sinon un seul nouvel essai (échec réseau transitoire).
export function isRetryable(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && (error.status === 400 || error.status === 403)) {
    return false;
  }
  return failureCount < 1;
}

// Messages zod : fonctions évaluées au parse, dans la langue active (une chaîne de module resterait figée à l'import).
const capacityMessage = { error: () => i18n.t("profitability:member.errors.capacity", { max: MAX_WEEKLY_CAPACITY_HOURS }) };
const costMessage = { error: () => i18n.t("profitability:member.errors.cost") };
const capacityDecimalsMessage = { error: () => i18n.t("profitability:member.errors.capacity_decimals") };
const costDecimalsMessage = { error: () => i18n.t("profitability:member.errors.cost_decimals") };
const DECIMAL_SCALE = 100; // 2 décimales, comme `maxDecimalPlaces: 2` côté API (UpdateMemberProfileDto)

// Miroir de `maxDecimalPlaces: 2` : le serveur répond 400 au-delà, sans message exploitable côté formulaire.
const hasAtMostTwoDecimals = (n: number): boolean => Math.round(n * DECIMAL_SCALE) / DECIMAL_SCALE === n;

// Accepte la virgule décimale française ("3,5" -> "3.5") ; l'API reçoit toujours un nombre à point.
function normalizeDecimal(value: unknown): unknown {
  return typeof value === "string" ? value.trim().replace(",", ".") : value;
}

// Miroir zod de MemberProfileInput. Capacité vide => erreur (0 refusé par gt(0)) ; coût vide => null
// (pas de coût renseigné, n'affecte que les saisies futures).
export const memberProfileFormSchema = z.object({
  weeklyCapacityHours: z.preprocess(
    normalizeDecimal,
    z.coerce.number(capacityMessage).gt(0, capacityMessage).max(MAX_WEEKLY_CAPACITY_HOURS, capacityMessage)
      .refine(hasAtMostTwoDecimals, capacityDecimalsMessage),
  ),
  costRate: z.preprocess(
    (value) => (value === "" || value === undefined ? null : normalizeDecimal(value)),
    z.coerce
      .number(costMessage)
      .min(0, costMessage)
      .refine(hasAtMostTwoDecimals, costDecimalsMessage)
      .nullable(),
  ),
});

export type MemberProfileFormInput = z.input<typeof memberProfileFormSchema>;
export type MemberProfileFormValues = z.output<typeof memberProfileFormSchema>;
