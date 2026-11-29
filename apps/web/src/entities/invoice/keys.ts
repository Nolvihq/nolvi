import { PROFITABILITY_KEY } from "@/entities/profitability/api";
import { TIME_ENTRIES_KEY } from "@/entities/time-entry/api";

// Clés TanStack Query de la facturation et listes invalidées par mutation (pures, testées — D-17).

export const INVOICES_KEY = ["invoices"] as const;
export const BILLABLE_TIME_KEY = ["invoices", "billable-time"] as const;
// Acomptes repris sur une facture finale (D-09) : sous INVOICES_KEY, invalidés avec toute mutation de facture.
export const AVAILABLE_DEPOSITS_KEY = ["invoices", "available-deposits"] as const;

type QueryKeys = readonly (readonly unknown[])[];

// Création : réserve des saisies (liste facturable) → la grille de temps doit refléter le verrou (D-17).
export const CREATE_DRAFT_INVALIDATES: QueryKeys = [INVOICES_KEY, BILLABLE_TIME_KEY, TIME_ENTRIES_KEY];
// Suppression d'un brouillon : saisies relâchées.
export const DELETE_DRAFT_INVALIDATES: QueryKeys = [INVOICES_KEY, TIME_ENTRIES_KEY, BILLABLE_TIME_KEY];
export const ISSUE_INVALIDATES: QueryKeys = [INVOICES_KEY, TIME_ENTRIES_KEY, PROFITABILITY_KEY];
// Avoir : saisies libérées (D-12) donc de nouveau facturables.
export const CREDIT_NOTE_INVALIDATES: QueryKeys = [
  INVOICES_KEY,
  TIME_ENTRIES_KEY,
  PROFITABILITY_KEY,
  BILLABLE_TIME_KEY,
];
export const MARK_PAID_INVALIDATES: QueryKeys = [INVOICES_KEY, PROFITABILITY_KEY];
