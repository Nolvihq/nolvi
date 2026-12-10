// Rapprochement d'un crédit avec une facture ouverte. Fonction pure : les factures arrivent en données, aucun accès base.
// Ce plan porte la règle SAFE ; le plan 05-05 complète la table (REVIEW, doublon de réclamation) derrière la même
// signature, d'où le type de résultat déjà complet.

import { normalizeForMatch } from "./normalize";

/** Facture ISSUED candidate : sans avoir, TTC strictement positif. */
export interface OpenInvoice {
  id: string;
  invoiceNumber: string;
  ttcCents: number;
  currency: string;
  /** Jour d'émission, YYYY-MM-DD (Paris). */
  issuedDay: string;
}

/** Un crédit à rapprocher. */
export interface MatchInput {
  id: string;
  amountCents: number;
  currency: string;
  /** Jour de valeur, YYYY-MM-DD. */
  valueDay: string;
  label: string;
}

export type MatchResult =
  | { kind: "SAFE"; invoiceId: string }
  | {
      kind: "REVIEW";
      invoiceId: string;
      gapCents: number;
      reason: "amount_gap" | "amount_only" | "duplicate_claim" | "date_before_issue";
    }
  | { kind: "UNMATCHED" };

const INVOICE_NUMBER_FORMAT = /^([A-Z]+)-(\d{4})-(\d+)$/;
// Séparateurs tolérés entre le préfixe, l'année et la séquence : `FA-2026-0001`, `FA 2026 0001`, `FA_2026.0001`.
const SEPARATORS = "[\\s\\-_./]*";

/**
 * Motif de recherche du numéro d'une facture dans un libellé normalisé (majuscules, sans accents).
 * Construit à partir des seules parties analysées du numéro, jamais de la chaîne brute : null si la forme n'est pas
 * `SERIE-ANNEE-SEQUENCE`. Les séparateurs sont tolérés par le motif plutôt que retirés avant la recherche, car retirer
 * puis chercher une sous-chaîne ne peut pas imposer de borne de chiffres (`FA2026000112` contiendrait la facture 1).
 * Avec préfixe : il ne suit ni lettre ni chiffre. Sans préfixe (`2026-0001`) : l'année ne suit aucun chiffre.
 * Dans les deux cas la séquence n'est pas suivie d'un chiffre, donc `FA-2026-00012` n'est pas la facture 0001.
 */
export function invoiceNumberPattern(invoiceNumber: string): RegExp | null {
  const parts = INVOICE_NUMBER_FORMAT.exec(invoiceNumber);
  if (parts === null) return null;
  const [, series, year, sequence] = parts;
  return new RegExp(`(?:(?<![A-Z0-9])${series}${SEPARATORS}|(?<![0-9]))${year}${SEPARATORS}${sequence}(?![0-9])`);
}

interface InvoicePattern {
  invoice: OpenInvoice;
  pattern: RegExp;
}

function isSafe(credit: MatchInput, invoice: OpenInvoice): boolean {
  return (
    credit.amountCents === invoice.ttcCents &&
    credit.currency === invoice.currency &&
    credit.valueDay >= invoice.issuedDay
  );
}

/**
 * Classe chaque crédit. SAFE : un seul numéro de facture ouverte dans le libellé, montant égal au centime, même
 * devise, jour de valeur au plus tôt le jour d'émission. Tout autre crédit est UNMATCHED dans ce plan.
 */
export function matchCredits(
  credits: readonly MatchInput[],
  invoices: readonly OpenInvoice[],
): Map<string, MatchResult> {
  const patterns: InvoicePattern[] = invoices.flatMap((invoice) => {
    const pattern = invoiceNumberPattern(invoice.invoiceNumber);
    return pattern === null ? [] : [{ invoice, pattern }];
  });

  const results = new Map<string, MatchResult>();
  for (const credit of credits) {
    const label = normalizeForMatch(credit.label);
    const hits = patterns.filter(({ pattern }) => pattern.test(label));
    const only = hits.length === 1 ? hits[0] : undefined;
    results.set(
      credit.id,
      only !== undefined && isSafe(credit, only.invoice)
        ? { kind: "SAFE", invoiceId: only.invoice.id }
        : { kind: "UNMATCHED" },
    );
  }
  return results;
}
