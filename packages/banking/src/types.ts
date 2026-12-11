// Formes échangées entre les lecteurs de relevés, l'empreinte et le rapprocheur. Données pures, sans accès base.

import type { BankStatementFormat } from "@nolvi/shared";

/** Format d'un relevé importé (miroir de l'enum Prisma, défini dans le contrat partagé). */
export type BankFormat = BankStatementFormat;

/** Un crédit extrait d'un relevé. */
export interface ParsedCredit {
  /**
   * Compte brut du bloc de relevé qui porte ce crédit (un fichier CAMT ou OFX peut contenir plusieurs comptes).
   * Jamais persisté : il n'entre que dans l'empreinte, sous forme hachée.
   */
  accountId: string | null;
  /** Jour de valeur, YYYY-MM-DD. */
  valueDay: string;
  /** Montant strictement positif, en centimes. */
  amountCents: number;
  currency: string;
  label: string;
  payerName: string | null;
  bankRef: string | null;
}

/** Résultat de lecture d'un relevé complet. */
export interface ParsedStatement {
  format: BankFormat;
  /** Compte masqué du premier compte du fichier, null s'il n'y en a pas. */
  accountLabel: string | null;
  /** Premier jour couvert (YYYY-MM-DD), null si le format ne le dit pas. */
  periodFrom: string | null;
  /** Dernier jour couvert (YYYY-MM-DD), calculé sur toutes les lignes avant le filtre des crédits. */
  periodTo: string;
  credits: ParsedCredit[];
  /** Lignes lues qui ne sont pas des crédits (débits, montants nuls). */
  skippedNonCredit: number;
}

/** Un crédit et sa clé de dédoublonnage. */
export type FingerprintedCredit = ParsedCredit & { fingerprint: string };
