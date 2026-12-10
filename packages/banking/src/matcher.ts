// Rapprochement d'un crédit avec une facture ouverte. Fonction pure : les factures arrivent en données, aucun accès base.
// La table de décision SAFE / REVIEW / UNMATCHED est celle de « Validation des correspondances » (CONTEXT, BANK-03).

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
 * Avec préfixe : il ne suit ni lettre ni chiffre. Sans préfixe (`2026-0001`) : l'année ne suit ni chiffre, ni lettre,
 * ni lettre collée à un séparateur (`AV-2026-0001` est le numéro d'une autre série, pas celui de `FA-2026-0001`).
 * Dans les deux cas la séquence n'est pas suivie d'un chiffre, donc `FA-2026-00012` n'est pas la facture 0001.
 */
export function invoiceNumberPattern(invoiceNumber: string): RegExp | null {
  const parts = INVOICE_NUMBER_FORMAT.exec(invoiceNumber);
  if (parts === null) return null;
  const [, series, year, sequence] = parts;
  return new RegExp(
    `(?:(?<![A-Z0-9])${series}${SEPARATORS}|(?<![A-Z0-9])(?<![A-Z][\\-_./]))${year}${SEPARATORS}${sequence}(?![0-9])`,
  );
}

interface InvoicePattern {
  invoice: OpenInvoice;
  pattern: RegExp;
}

// Toutes les positions où une année de quatre chiffres suivie d'une séquence pourrait commencer. L'anticipation
// (lookahead) permet des départs qui se chevauchent (`2026 2027 0001` contient `2027 0001`).
const YEAR_SEQUENCE_CANDIDATES = new RegExp(String.raw`(?=(?<![0-9])(\d{4})${SEPARATORS}(\d+)(?![0-9]))`, "g");

/** Clé d'index d'un numéro : année et séquence collées, sans la série. */
function yearSequenceKey(year: string, sequence: string): string {
  return `${year}${sequence}`;
}

function amountKey(currency: string, cents: number): string {
  return `${currency}|${cents}`;
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** Une facture peut recevoir ce crédit : même devise, montant égal au centime, jour de valeur au plus tôt le jour d'émission. */
function isExactCandidate(credit: MatchInput, invoice: OpenInvoice): boolean {
  return (
    credit.currency === invoice.currency &&
    credit.amountCents === invoice.ttcCents &&
    credit.valueDay >= invoice.issuedDay
  );
}

function amountOnly(invoiceId: string): MatchResult {
  return { kind: "REVIEW", invoiceId, gapCents: 0, reason: "amount_only" };
}

/** Décide le sort d'un crédit selon les numéros de facture trouvés dans son libellé (table de CONTEXT). */
function decide(
  credit: MatchInput,
  hits: readonly OpenInvoice[],
  sameAmount: readonly OpenInvoice[],
): MatchResult {
  const [only] = hits;
  // Un seul numéro trouvé : le montant et la date départagent SAFE et « à vérifier ».
  if (hits.length === 1 && only !== undefined) {
    if (credit.amountCents !== only.ttcCents) {
      return { kind: "REVIEW", invoiceId: only.id, gapCents: credit.amountCents - only.ttcCents, reason: "amount_gap" };
    }
    if (credit.valueDay < only.issuedDay) {
      return { kind: "REVIEW", invoiceId: only.id, gapCents: 0, reason: "date_before_issue" };
    }
    return { kind: "SAFE", invoiceId: only.id };
  }
  // Plusieurs numéros : seul celui qui a le montant exact peut être proposé, et jamais comme sûr.
  // Aucun numéro : une seule facture ouverte de ce montant exact peut être proposée à vérifier.
  const pool = hits.length >= 2 ? hits : sameAmount;
  const exact = pool.filter((invoice) => isExactCandidate(credit, invoice));
  const [single] = exact;
  return exact.length === 1 && single !== undefined ? amountOnly(single.id) : { kind: "UNMATCHED" };
}

/** Deux virements sûrs pour la même facture (paiement en double) : les deux attendent le propriétaire. */
function downgradeDuplicateClaims(results: Map<string, MatchResult>): void {
  const safeByInvoice = new Map<string, string[]>();
  for (const [creditId, result] of results) {
    if (result.kind === "SAFE") pushTo(safeByInvoice, result.invoiceId, creditId);
  }
  for (const [invoiceId, creditIds] of safeByInvoice) {
    if (creditIds.length < 2) continue;
    for (const creditId of creditIds) {
      results.set(creditId, { kind: "REVIEW", invoiceId, gapCents: 0, reason: "duplicate_claim" });
    }
  }
}

/**
 * Classe chaque crédit : SAFE (un numéro, montant au centime, même devise, jour de valeur non antérieur à l'émission),
 * REVIEW (écart, montant seul, date antérieure, double paiement) ou UNMATCHED. Les motifs et les index (année et
 * séquence, montant) sont construits une seule fois par appel : un libellé ne teste que les factures dont les chiffres
 * y figurent, pas toutes les factures ouvertes.
 */
export function matchCredits(
  credits: readonly MatchInput[],
  invoices: readonly OpenInvoice[],
): Map<string, MatchResult> {
  const byNumber = new Map<string, InvoicePattern[]>();
  const byAmount = new Map<string, OpenInvoice[]>();
  for (const invoice of invoices) {
    pushTo(byAmount, amountKey(invoice.currency, invoice.ttcCents), invoice);
    const parts = INVOICE_NUMBER_FORMAT.exec(invoice.invoiceNumber);
    const pattern = invoiceNumberPattern(invoice.invoiceNumber);
    if (parts === null || pattern === null) continue;
    pushTo(byNumber, yearSequenceKey(parts[2] ?? "", parts[3] ?? ""), { invoice, pattern });
  }

  const results = new Map<string, MatchResult>();
  for (const credit of credits) {
    const label = normalizeForMatch(credit.label);
    const hits = new Map<string, OpenInvoice>();
    for (const found of label.matchAll(YEAR_SEQUENCE_CANDIDATES)) {
      for (const { invoice, pattern } of byNumber.get(yearSequenceKey(found[1] ?? "", found[2] ?? "")) ?? []) {
        if (invoice.currency === credit.currency && pattern.test(label)) hits.set(invoice.id, invoice);
      }
    }
    const sameAmount = byAmount.get(amountKey(credit.currency, credit.amountCents)) ?? [];
    results.set(credit.id, decide(credit, [...hits.values()], sameAmount));
  }
  downgradeDuplicateClaims(results);
  return results;
}
