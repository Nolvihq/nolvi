import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MarkRefundManualInput, RefundLookupDto } from "@nolvi/shared";
import { api } from "@/shared/api/client";
import { INVOICES_KEY } from "@/entities/invoice/keys";
import { refundRefetchIntervalMs } from "./model";

// Couche data du remboursement d'un avoir (RFD-02, D-19). Les trois routes sont indexées par l'id de l'avoir :
// le web n'envoie jamais l'id de la ligne Refund. Le serveur reste l'autorité (403 hors owner, 409 hors état).

export const REFUND_KEY = "credit-note-refund";

export function refundKey(creditNoteId: string) {
  return [REFUND_KEY, creditNoteId] as const;
}

// Rafraîchissement toutes les 30 s, onglet visible seulement, tant que le remboursement va changer tout seul.
// `refetchOnWindowFocus` garde son défaut TanStack : un échec SEPA tardif apparaît au retour sur l'onglet.
export function useCreditNoteRefund(creditNoteId: string, enabled: boolean) {
  return useQuery<RefundLookupDto>({
    queryKey: refundKey(creditNoteId),
    queryFn: () => api.get<RefundLookupDto>(`/invoices/${creditNoteId}/refund`),
    enabled,
    refetchInterval: (query) => refundRefetchIntervalMs(query.state.data?.refund?.status),
    refetchIntervalInBackground: false,
  });
}

function useRefundMutation<TInput>(creditNoteId: string, send: (input: TInput) => Promise<void>) {
  const qc = useQueryClient();
  return useMutation<void, Error, TInput>({
    mutationFn: send,
    // Aucun changement optimiste : la carte est relue à la fin de la mutation, réussie ou non (409 compris).
    onSettled: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: refundKey(creditNoteId) }),
        qc.invalidateQueries({ queryKey: INVOICES_KEY }),
      ]);
    },
  });
}

export function useRetryRefund(creditNoteId: string) {
  return useRefundMutation<void>(creditNoteId, () => api.post<void>(`/invoices/${creditNoteId}/refund/retry`));
}

export function useMarkRefundManual(creditNoteId: string) {
  return useRefundMutation<MarkRefundManualInput>(creditNoteId, (input) =>
    api.post<void>(`/invoices/${creditNoteId}/refund/mark-manual`, input),
  );
}
