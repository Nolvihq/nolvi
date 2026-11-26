// @kessel/shared/contracts/timetrack — Contrats partagés du module time-tracking (FX-04).
//
// SOURCE DE VÉRITÉ UNIQUE : validation SIREN/SIRET côté serveur ET web, TypeScript PUR,
// AUCUN import de framework. Implémente l'algorithme de Luhn (INSEE standard) + l'exception
// réglementaire La Poste (tout SIRET 14 chiffres dont la somme des chiffres est divisible par 5).
// Y vivent aussi l'enum de workflow TimeEntryStatus + sa table de transitions (anti-drift front/back)
// et les shapes d'input/réponse consommés par les Plans 02/03/04.

// === Workflow d'approbation (TIME-08) — enum const-object, pattern DealStatus ===
// Ordre fixe (les migrations Prisma et les plans suivants en dépendent).
export const TimeEntryStatus = {
  DRAFT: "DRAFT",
  SUBMITTED: "SUBMITTED",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
} as const;
export type TimeEntryStatus = (typeof TimeEntryStatus)[keyof typeof TimeEntryStatus];
export const TIME_ENTRY_STATUS_VALUES = Object.values(TimeEntryStatus) as TimeEntryStatus[];

// Transitions autorisées (source unique, dérivée par api ET web). Tout le reste = rejeté.
// REJECTED -> DRAFT autorisé : l'auteur corrige et re-soumet après un rejet (Open Question 3 = OUI).
export const ALLOWED_TRANSITIONS: Record<TimeEntryStatus, TimeEntryStatus[]> = {
  DRAFT: ["SUBMITTED"],
  SUBMITTED: ["APPROVED", "REJECTED"],
  APPROVED: [],
  REJECTED: ["DRAFT"],
};

// Longueurs légales INSEE.
const SIREN_LENGTH = 9;
const SIRET_LENGTH = 14;

// Exception La Poste (INSEE §4) : certains SIRET valides (notamment les établissements La Poste)
// n'honorent pas l'algorithme de Luhn mais leur somme de chiffres est divisible par 5.
const LA_POSTE_MULTIPLE = 5;

/**
 * Valide un SIREN (9 chiffres) ou un SIRET (14 chiffres) par l'algorithme de Luhn,
 * avec l'exception réglementaire INSEE La Poste (FX-04 : SIRET dont digitSum % 5 === 0).
 *
 * Ne nettoie JAMAIS la valeur en entrée (espaces, tirets, points -> rejet direct).
 */
export function isValidSirenSiret(value: string): boolean {
  // Garde stricte : uniquement des chiffres, longueur 9 ou 14.
  if (!/^[0-9]+$/.test(value)) return false;
  if (value.length !== SIREN_LENGTH && value.length !== SIRET_LENGTH) return false;

  return luhnOk(value) || isLaPosteException(value);
}

/** Algorithme de Luhn (INSEE) : double les chiffres aux positions paires depuis la droite,
 *  soustrait 9 si le double dépasse 9 ; valide si la somme totale % 10 === 0. */
function luhnOk(value: string): boolean {
  let sum = 0;
  for (let i = 0; i < value.length; i++) {
    const posFromRight = value.length - 1 - i;
    let digit = parseInt(value[i], 10);
    if (posFromRight % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

/** Exception La Poste (INSEE §4) : s'applique aux SIRET 14 chiffres dont la somme des chiffres
 *  est divisible par LA_POSTE_MULTIPLE (5). Couvre le siège ET les établissements La Poste
 *  qui échouent au Luhn pur mais respectent cette règle complémentaire. */
function isLaPosteException(value: string): boolean {
  if (value.length !== SIRET_LENGTH) return false;
  return digitSum(value) % LA_POSTE_MULTIPLE === 0;
}

/** Somme des chiffres décimaux d'une chaîne de chiffres. */
function digitSum(value: string): number {
  let sum = 0;
  for (const ch of value) {
    sum += parseInt(ch, 10);
  }
  return sum;
}

// === Shapes d'input/réponse (boundary) — TypeScript PUR, dérivés par api et web (anti-drift) ===

// Input d'écriture d'une saisie de temps (TIME-01). billable défaut true côté domaine (opt-out, TIME-03).
export interface TimeEntryInput {
  projectId: string;
  taskId?: string | null;
  date: string; // ISO date string au boundary
  durationMinutes: number;
  description?: string | null; // facultative (D-08) ; libellé de facture de repli via timeEntryInvoiceLabel
  billable?: boolean; // défaut true côté domaine
}

// Réponse API d'une saisie de temps. Decimal -> string au boundary (Pitfall 2), dates ISO string.
export interface TimeEntryDto {
  id: string;
  projectId: string;
  taskId: string | null;
  userId: string;
  date: string;
  durationMinutes: number;
  description: string | null;
  billable: boolean;
  hourlyRate: string; // Decimal -> string au boundary (snapshot figé, TIME-04)
  status: TimeEntryStatus;
  approvedById: string | null;
  approvedAt: string | null;
  invoicedAt: string | null; // TIME-07 : non null = verrouillée (lecture seule côté UI)
  createdAt: string;
  updatedAt: string;
}

// Saisie enrichie pour la grille hebdomadaire. Ne porte JAMAIS le coût interne (donnée de salaire, owner only).
export interface TimeEntryViewDto extends TimeEntryDto {
  projectTitle: string;
  taskTitle: string | null;
  userName: string | null;
  userEmail: string | null;
  // D-14 : « Facturé » = ISSUED/PAID, « En brouillon » = DRAFT ; le verrou reste invoicedAt.
  invoiceStatus: "DRAFT" | "ISSUED" | "PAID" | null;
}

export interface TeamMemberDto {
  userId: string;
  name: string | null;
  email: string | null;
}

export interface SubmitWeekInput {
  from: string;
  to: string;
}

export interface SubmitWeekResultDto {
  submitted: number;
}

// Messages 403/404 stables (D-11/D-12), assertés par les e2e.
export const TIME_ENTRY_ERRORS = {
  NOT_FOUND: "Saisie de temps introuvable dans l'organisation.",
  NOT_AUTHOR: "Seul l'auteur peut modifier cette saisie.",
  LOCKED_STATUS: "Saisie soumise ou approuvée : verrouillée.",
  INVOICED: "Saisie facturée : verrouillée (TIME-07).",
  TASK_NOT_IN_PROJECT: "Tâche introuvable dans ce projet.",
  OWNER_ONLY_READ: "Seul l'owner peut consulter le temps d'un autre membre.",
  CONCURRENT_CHANGE: "Saisie modifiée entre-temps. Rechargez la page.",
} as const;

/** Clés de catalogue API (domain.json) des messages ci-dessus, mêmes noms de propriété : posées au site de levée. */
export const TIME_ENTRY_ERROR_KEYS = {
  NOT_FOUND: "domain.time_entry.not_found",
  NOT_AUTHOR: "domain.time_entry.not_author",
  LOCKED_STATUS: "domain.time_entry.locked_status",
  INVOICED: "domain.time_entry.invoiced",
  TASK_NOT_IN_PROJECT: "domain.time_entry.task_not_in_project",
  OWNER_ONLY_READ: "domain.time_entry.owner_only_read",
  CONCURRENT_CHANGE: "domain.time_entry.concurrent_change",
} as const satisfies Record<keyof typeof TIME_ENTRY_ERRORS, string>;

const YMD_LENGTH = 10;

/** DD/MM/YYYY à partir des 10 premiers caractères d'une date ISO (sans objet Date, pas de dérive de fuseau). */
function formatFrDate(isoDate: string): string {
  const ymd = isoDate.slice(0, YMD_LENGTH);
  return `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;
}

/**
 * Libellé de ligne de facture (D-08) : la description si non blanche, sinon
 * "Projet - Tâche - JJ/MM/AAAA" (ou "Projet - JJ/MM/AAAA" sans tâche). Jamais vide.
 */
export function timeEntryInvoiceLabel(input: {
  description: string | null;
  projectTitle: string;
  taskTitle: string | null;
  date: string;
}): string {
  const description = input.description?.trim();
  if (description) return description;
  const parts = [input.projectTitle, input.taskTitle, formatFrDate(input.date)];
  return parts.filter((p): p is string => p !== null && p !== "").join(" - ");
}

// Agrégat par projet (TIME-06) : minutes + coût, split billable/non-billable. Coûts Decimal -> string.
export interface ProjectTimeAggregateDto {
  projectId: string;
  billableMinutes: number;
  nonBillableMinutes: number;
  billableCost: string; // Decimal -> string
  nonBillableCost: string; // Decimal -> string
}
