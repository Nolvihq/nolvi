import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  AvailableDepositDto,
  BillableTimeListDto,
  CreateInvoiceInput,
  DeliveryAddress,
  DepositRef,
  InvoiceDetailDto,
  InvoiceDto,
  InvoiceLineInput,
  InvoiceLineVatRateInput,
  InvoiceListItemDto,
  InvoicePayLinkDto,
  MarkInvoicePaidInput,
  OperationCategory,
} from "@kessel/shared";
import { ApiError, api } from "@/shared/api/client";
import { isRetryable } from "@/entities/profitability/model";
import {
  AVAILABLE_DEPOSITS_KEY,
  BILLABLE_TIME_KEY,
  CREATE_DRAFT_INVALIDATES,
  CREDIT_NOTE_INVALIDATES,
  DELETE_DRAFT_INVALIDATES,
  INVOICES_KEY,
  ISSUE_INVALIDATES,
  MARK_PAID_INVALIDATES,
} from "./keys";

// Couche data des factures (couche `entities`). Les mutations n'affichent AUCUN toast : les écrans
// choisissent la copie de l'UI-SPEC. Le serveur reste l'autorité (rôle, identité légale, montants).

export { INVOICES_KEY };
const STALE_TIME_MS = 30_000;

function invalidateAll(queryClient: QueryClient, keys: readonly (readonly unknown[])[]): void {
  for (const queryKey of keys) queryClient.invalidateQueries({ queryKey });
}

// Une facture absente (404) ou interdite (403) / invalide (400) ne se corrige pas en réessayant.
function noRetryOn4xx(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && (error.status === 400 || error.status === 403 || error.status === 404)) {
    return false;
  }
  return failureCount < 1;
}

export function useInvoices(params?: { projectId?: string }) {
  return useQuery({
    queryKey: [...INVOICES_KEY, "list", params ?? {}],
    queryFn: () =>
      api.get<InvoiceListItemDto[]>("/invoices", params?.projectId ? { projectId: params.projectId } : undefined),
    staleTime: STALE_TIME_MS,
    retry: isRetryable,
  });
}

export function useInvoice(id: string) {
  return useQuery({
    queryKey: [...INVOICES_KEY, id],
    queryFn: () => api.get<InvoiceDetailDto>(`/invoices/${id}`),
    enabled: Boolean(id),
    retry: noRetryOn4xx,
  });
}

export function useBillableTime(projectId: string | null, range: { from: string | null; to: string | null }) {
  return useQuery({
    queryKey: [...BILLABLE_TIME_KEY, projectId, range],
    queryFn: () => {
      const query: Record<string, string> = { projectId: projectId as string };
      if (range.from) query.from = range.from;
      if (range.to) query.to = range.to;
      return api.get<BillableTimeListDto>("/invoices/billable-time", query);
    },
    enabled: projectId != null,
    retry: isRetryable,
  });
}

/** D-09 : acomptes encaissés du projet, proposés à la reprise ; liste vide pour un projet inconnu (jamais 404). */
export function useAvailableDeposits(projectId: string | null) {
  return useQuery({
    queryKey: [...AVAILABLE_DEPOSITS_KEY, projectId],
    queryFn: () => api.get<AvailableDepositDto[]>("/invoices/available-deposits", { projectId: projectId as string }),
    enabled: projectId != null,
    retry: isRetryable,
  });
}

export function useCreateInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateInvoiceInput) => api.post<InvoiceDetailDto>("/invoices", input),
    onSuccess: () => invalidateAll(queryClient, CREATE_DRAFT_INVALIDATES),
  });
}

export interface UpdateInvoiceInput {
  clientOrgId?: string | null;
  dueDate?: string | null;
  freeLines?: InvoiceLineInput[];
  lineVatRates?: InvoiceLineVatRateInput[];
  operationCategory?: OperationCategory;
  deliveryAddress?: DeliveryAddress | null;
  depositRefs?: DepositRef[];
  // N° d'engagement Chorus Pro (D-15) : brouillon seulement, vide = effacement.
  commitmentNumber?: string | null;
}

export function useUpdateInvoice(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateInvoiceInput) => api.patch<InvoiceDetailDto>(`/invoices/${id}`, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
    },
  });
}

export function useDeleteInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<void>(`/invoices/${id}`),
    onSuccess: () => invalidateAll(queryClient, DELETE_DRAFT_INVALIDATES),
  });
}

function useMoneyMutation(path: (id: string) => string, invalidates: readonly (readonly unknown[])[]) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<InvoiceDto>(path(id)),
    onSuccess: () => invalidateAll(queryClient, invalidates),
  });
}

export function useIssueInvoice() {
  return useMoneyMutation((id) => `/invoices/${id}/issue`, ISSUE_INVALIDATES);
}

export function useCreateCreditNote() {
  return useMoneyMutation((id) => `/invoices/${id}/credit-note`, CREDIT_NOTE_INVALIDATES);
}

/** D-13 : paiement manuel hors Stripe (owner-only côté serveur). */
export function useMarkInvoicePaid() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: MarkInvoicePaidInput }) =>
      api.post<InvoiceDetailDto>(`/invoices/${id}/mark-paid`, input),
    onSuccess: () => invalidateAll(queryClient, MARK_PAID_INVALIDATES),
  });
}

export function useCreatePayLink() {
  return useMutation({
    mutationFn: (id: string) => api.post<InvoicePayLinkDto>(`/invoices/${id}/pay-link`),
  });
}

/** D-02 : révoque l'ancien lien et en crée un nouveau (409 si un paiement est en cours). */
export function useRegeneratePayLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<InvoicePayLinkDto>(`/invoices/${id}/pay-link/regenerate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
    },
  });
}

export function useRecordReminder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<InvoiceDto>(`/invoices/${id}/reminder`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
    },
  });
}

export interface SendInvoiceEmailInput {
  id: string;
  to: string;
  locale: "fr" | "en";
}

function useSendEmailMutation(suffix: "send" | "reminder/send") {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, to, locale }: SendInvoiceEmailInput) =>
      api.post<{ sent: true; to: string }>(`/invoices/${id}/${suffix}`, { to, locale }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
    },
  });
}

/** D-06.3 : envoi de la facture par email (PDF + lien de paiement). */
export function useSendInvoiceEmail() {
  return useSendEmailMutation("send");
}

/** D-06.2 : relance réelle par email (lien de paiement, sans PDF) ; incrémente le compteur de relances. */
export function useSendReminderEmail() {
  return useSendEmailMutation("reminder/send");
}

export function useRegenerateFacturx() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<InvoiceDto>(`/invoices/${id}/facturx/regenerate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
    },
  });
}

// Téléchargement via le cookie httpOnly (credentials include, T-6-13) ; l'URL objet est révoquée
// juste après le clic. Lève en cas d'échec : l'appelant affiche le toast.
export async function downloadInvoiceFile(
  id: string,
  kind: "pdf" | "facturx",
  invoiceNumber: string,
): Promise<void> {
  const blob = await api.getBlob(`/invoices/${id}/${kind}`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = kind === "pdf" ? `${invoiceNumber}.pdf` : `${invoiceNumber}-facturx.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
