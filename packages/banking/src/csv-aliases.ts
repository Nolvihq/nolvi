// Dictionnaire des noms de colonnes d'un export CSV bancaire. C'est de la DONNÉE : le lecteur (csv.ts) ne contient
// aucun nom de banque. Pour prendre en charge une nouvelle banque, ajouter ses intitulés ici et une fixture dans
// `__fixtures__`, sans toucher au lecteur.
//
// ATTENTION, profils supposés [ASSUMED] : chaque intitulé vient de descriptions publiques d'exports (RESEARCH A5, confiance
// faible), pas d'un export réel. À vérifier contre de vrais fichiers anonymisés lors de la recette du propriétaire
// (point 9 du plan 05-01). Un intitulé absent donne `csv_header_not_found`, jamais une colonne devinée.
//
// Les intitulés sont comparés sous forme normalisée : minuscules, sans accents, tout caractère non alphanumérique
// retiré (`Date de l'opération` donne `datedeloperation`). Dans chaque liste, l'ordre est la priorité. Une entrée
// qui finit par `*` est un préfixe (`montant*` accepte `Montant de l'opération`).

/** Rôle d'une colonne dans le relevé. */
export type CsvColumnRole =
  | "date"
  | "amount"
  | "credit"
  | "debit"
  | "direction"
  | "label"
  | "payer"
  | "bankRef"
  | "status"
  | "currency";

export const CSV_COLUMN_ALIASES: Readonly<Record<CsvColumnRole, readonly string[]>> = {
  // Date de valeur d'abord : c'est le jour où l'argent est arrivé. `date*` en dernier recours (« Date comptable »).
  date: [
    "datevaleur",
    "datedevaleur",
    "valuedate",
    "settlementdate*",
    "completeddate",
    "dateoperation",
    "datedoperation",
    "datedeloperation",
    "bookingdate",
    "date",
    "date*",
  ],
  amount: ["montant*", "amount*", "totalamount*"],
  credit: ["credit*"],
  debit: ["debit*"],
  direction: ["sens", "dc", "creditdebit", "cdtdbt"],
  label: [
    "libelle*",
    "description",
    "details*",
    "detail*",
    "reference",
    "paymentreference",
    "motif",
    "communication",
    "memo",
    "informationscomplementaires",
  ],
  payer: ["counterpartyname", "partnername", "contrepartie", "tiers", "beneficiaire", "payee", "nom*"],
  bankRef: ["transactionid"],
  status: ["state", "status", "statut"],
  currency: ["devise", "currency"],
};

/**
 * Mots qui, dans un intitulé (sous forme normalisée), l'écartent des colonnes de montant : soldes, frais, devise
 * étrangère, taux de change, et noms de tiers ou de moyens de paiement que les alias à préfixe `credit*` ou `debit*`
 * attraperaient (`Creditor Name`, `Credit Card`, `Créditeur IBAN`). `Crédit (EUR)` et `Crédit euros` restent des montants.
 */
export const CSV_HEADER_EXCLUSIONS: readonly string[] = [
  "solde",
  "balance",
  "fee",
  "frais",
  "foreign",
  "exchange",
  "creditor",
  "debtor",
  "name",
  "nom",
  "card",
  "carte",
  "iban",
];

/** Statuts de ligne ignorés (la ligne n'est pas un crédit réglé). Un statut inconnu ou vide ne fait rien perdre. */
export const CSV_SKIPPED_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "reverted",
  "declined",
  "failed",
  "processing",
  "canceled",
  "cancelled",
]);

/**
 * Valeurs de la colonne de sens qui désignent un crédit (comparées sans accents ni casse). Toute autre valeur,
 * `D`, `DÉBIT` ou inconnue, rend la ligne non créditrice : un sens incertain n'est jamais pris pour un crédit.
 */
export const CSV_CREDIT_DIRECTIONS: ReadonlySet<string> = new Set(["c", "cr", "crdt", "credit"]);

/** Nombre de lignes lues pour trouver la ligne d'en-tête (après un éventuel préambule de compte). */
export const CSV_HEADER_SCAN_ROWS = 30;
