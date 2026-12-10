import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BankConfirmBatchResultDto,
  BankImportResultDto,
  BankTransactionDto,
  BankTransactionListDto,
  ConfirmBankBatchInput,
  ConfirmBankTransactionInput,
} from "@nolvi/shared";
import { ApiError, api } from "@/shared/api/client";
import { languageHeaders } from "@/shared/i18n";
import { INVOICES_KEY } from "@/entities/invoice/keys";
import { isRetryable } from "@/entities/profitability/model";
import { BANK_KEY, bankTransactionsKey, type BankTransactionsParams } from "./keys";

// Couche data de l'écran Banque (couche `entities`). Aucun toast ici : l'écran choisit la copie.
// Le serveur reste l'autorité (rôle owner, statut du crédit, facture encore ouverte).

const STALE_TIME_MS = 15_000;

export function useBankTransactions(params: BankTransactionsParams) {
  const query: Record<string, string> = { page: String(params.page) };
  if (params.status) query.status = params.status;
  return useQuery({
    queryKey: bankTransactionsKey(params),
    queryFn: () => api.get<BankTransactionListDto>("/banking/transactions", query),
    staleTime: STALE_TIME_MS,
    placeholderData: keepPreviousData,
    // 403 (accès réservé) : inutile de réessayer.
    retry: isRetryable,
  });
}

// Corps JSON d'une réponse en erreur, undefined s'il est absent ou non JSON.
async function readJsonBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    // Corps vide ou non JSON : l'erreur reste portée par le seul statut.
    return undefined;
  }
}

/** Envoie le relevé en multipart. Le navigateur pose lui-même l'en-tête et la frontière du corps. */
export async function importBankStatement(file: File): Promise<BankImportResultDto> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/banking/imports", {
    method: "POST",
    credentials: "include",
    headers: languageHeaders(),
    body: form,
  });
  if (!res.ok) throw new ApiError(res.status, await readJsonBody(res));
  return (await res.json()) as BankImportResultDto;
}

function useInvalidateBankAndInvoices(): () => void {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: BANK_KEY });
    void queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
  };
}

export function useImportBankStatement() {
  const invalidate = useInvalidateBankAndInvoices();
  return useMutation({
    mutationFn: (file: File) => importBankStatement(file),
    onSettled: invalidate,
  });
}

export function useConfirmBankTransaction() {
  const invalidate = useInvalidateBankAndInvoices();
  return useMutation({
    mutationFn: ({ id, invoiceId }: { id: string } & ConfirmBankTransactionInput) => {
      const body: ConfirmBankTransactionInput = invoiceId ? { invoiceId } : {};
      return api.post<BankTransactionDto>(`/banking/transactions/${id}/confirm`, body);
    },
    onSettled: invalidate,
  });
}

export function useConfirmBankBatch() {
  const invalidate = useInvalidateBankAndInvoices();
  return useMutation({
    mutationFn: (input: ConfirmBankBatchInput) =>
      api.post<BankConfirmBatchResultDto>("/banking/transactions/confirm-batch", input),
    onSettled: invalidate,
  });
}

export function useIgnoreBankTransaction() {
  const invalidate = useInvalidateBankAndInvoices();
  return useMutation({
    mutationFn: (id: string) => api.post<BankTransactionDto>(`/banking/transactions/${id}/ignore`),
    onSettled: invalidate,
  });
}
