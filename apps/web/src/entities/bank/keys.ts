import type { BankTransactionStatus } from "@nolvi/shared";

// Clés TanStack Query de l'écran Banque. Toute mutation invalide BANK_KEY (liste) et INVOICES_KEY (factures payées).

export const BANK_KEY = ["bank"] as const;

export interface BankTransactionsParams {
  /** Absent = « À traiter » : l'API répond alors sans crédit validé ni ignoré. */
  status?: BankTransactionStatus;
  page: number;
}

export function bankTransactionsKey({ status, page }: BankTransactionsParams) {
  return [...BANK_KEY, "transactions", { status: status ?? null, page }] as const;
}
