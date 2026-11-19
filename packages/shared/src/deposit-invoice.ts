import type Decimal from "decimal.js";
import type { BudgetVatLineInput } from "./deposit-deduction";

export interface DepositRateGroup {
  vatRate: number;
  weight: Decimal;
}
export interface DepositInvoiceLine {
  description: string;
  quantity: "1";
  unitPrice: string;
  vatRate: number;
}
export interface DepositInvoiceBreakdown {
  lines: DepositInvoiceLine[];
  invoiceTtcCents: number;
  gapCents: number;
}

export function depositRateGroups(_budgetLines: readonly BudgetVatLineInput[], _fallbackRate: number): DepositRateGroup[] {
  throw new Error("not implemented");
}

export function buildDepositInvoiceLines(_input: {
  amountCents: number;
  groups: readonly DepositRateGroup[];
  regime: "NORMAL" | "FRANCHISE" | "INTRACOM";
  label: (vatRate: number) => string;
}): DepositInvoiceBreakdown {
  throw new Error("not implemented");
}
