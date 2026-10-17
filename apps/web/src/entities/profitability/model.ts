import { z } from "zod";
import { MAX_WEEKLY_CAPACITY_HOURS } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";

// Modèle de l'entité Rentabilité côté web (couche `entities`) : formatage FR et validation du profil membre.
//
// Les montants arrivent de l'API en chaînes décimales. `Number()` n'est utilisé ici que pour l'AFFICHAGE
// (Intl) — jamais pour sommer ou comparer des montants (règle projet, 04-UI-SPEC §Interaction & State).

export const EM_DASH = "—";

const EUR_FORMAT = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const HOURS_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const PCT_FORMAT = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const MINUTES_PER_HOUR = 60;

export function formatEur(amount: string | null): string {
  return amount === null ? EM_DASH : EUR_FORMAT.format(Number(amount));
}

export function formatHoursFromMinutes(minutes: number): string {
  return `${HOURS_FORMAT.format(minutes / MINUTES_PER_HOUR)} h`;
}

export function formatPct(pct: string | null): string {
  return pct === null ? EM_DASH : `${PCT_FORMAT.format(Number(pct))} %`;
}

// Opération sur la chaîne (pas de Date) : évite tout décalage de fuseau sur une date calendaire.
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

const CAPACITY_MESSAGE = `La capacité doit être supérieure à 0 et ne pas dépasser ${MAX_WEEKLY_CAPACITY_HOURS} h.`;
const COST_MESSAGE = "Le coût horaire doit être un nombre positif ou nul.";
const CAPACITY_DECIMALS_MESSAGE = "La capacité accepte deux décimales au maximum.";
const COST_DECIMALS_MESSAGE = "Le coût horaire accepte deux décimales au maximum.";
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
    z.coerce.number({ message: CAPACITY_MESSAGE }).gt(0, CAPACITY_MESSAGE).max(MAX_WEEKLY_CAPACITY_HOURS, CAPACITY_MESSAGE)
      .refine(hasAtMostTwoDecimals, CAPACITY_DECIMALS_MESSAGE),
  ),
  costRate: z.preprocess(
    (value) => (value === "" || value === undefined ? null : normalizeDecimal(value)),
    z.coerce
      .number({ message: COST_MESSAGE })
      .min(0, COST_MESSAGE)
      .refine(hasAtMostTwoDecimals, COST_DECIMALS_MESSAGE)
      .nullable(),
  ),
});

export type MemberProfileFormInput = z.input<typeof memberProfileFormSchema>;
export type MemberProfileFormValues = z.output<typeof memberProfileFormSchema>;
