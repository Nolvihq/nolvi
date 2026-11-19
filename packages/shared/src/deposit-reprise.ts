import type { BudgetVatLineInput } from "./deposit-deduction";

export interface RateAmount {
  vatRate: number;
  ht: string;
}
export interface RepriseDeposit<R> {
  ref: R;
  perRate: readonly RateAmount[];
  label: (vatRate: number, ht: string) => string;
}
export interface RepriseLine<R> {
  ref: R;
  description: string;
  quantity: "-1";
  unitPrice: string;
  vatRate: number;
}

export function remainingByRate(_total: readonly RateAmount[], _consumed: readonly RateAmount[]): RateAmount[] {
  throw new Error("not implemented");
}
export function buildDepositRepriseLines<R>(_input: {
  bases: readonly RateAmount[];
  deposits: readonly RepriseDeposit<R>[];
}): RepriseLine<R>[] {
  throw new Error("not implemented");
}
export function legacyDepositHtByRate(_input: {
  amountCents: number;
  budgetLines: readonly BudgetVatLineInput[];
  paymentsAreTtc: boolean;
  fallbackRate: number;
}): RateAmount[] {
  throw new Error("not implemented");
}
export function repriseLabelForInvoice(_number: string, _issuedOn: string, _vatRate: number): string {
  throw new Error("not implemented");
}
export function repriseLabelForPayment(_paidOn: string, _ttcCents: number, _vatRate: number, _ht: string): string {
  throw new Error("not implemented");
}
export function formatVatRatePercent(_vatRate: number): string {
  throw new Error("not implemented");
}
export function formatEurosFr(_amount: string): string {
  throw new Error("not implemented");
}
