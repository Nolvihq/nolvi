import type { InvoiceBankInfoDto } from "@nolvi/shared";

// Fraîcheur du relevé bancaire d'une facture : l'API décide des drapeaux, le web choisit seulement le texte.

export interface BankFreshnessView {
  line: "none" | "up_to";
  date: string | null;
  warning: "no_statement" | "before_due" | null;
  pending: boolean;
}

export function bankFreshness(bank: InvoiceBankInfoDto): BankFreshnessView {
  const hasStatement = bank.statementUpTo !== null;
  let warning: BankFreshnessView["warning"] = null;
  if (!hasStatement) warning = "no_statement";
  else if (bank.statementBeforeDueDate) warning = "before_due";
  return {
    line: hasStatement ? "up_to" : "none",
    date: bank.statementUpTo,
    warning,
    pending: bank.transferPending,
  };
}
