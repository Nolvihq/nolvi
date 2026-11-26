import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InvoiceTransmissionBadgeDto, InvoiceTransmissionLookupDto } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { INVOICES_KEY } from "@/entities/invoice/keys";
import { refetchIntervalMs } from "./transmission-model";

// Couche data de la transmission d'une facture (EINV-03, EINV-05, D-12).
// GET /api/einvoicing/invoices/:invoiceId/transmission, POST /api/einvoicing/transmissions/:id/retry (owner),
// et le renvoi de la notification d'encaissement (owner).

export const EINVOICE_TRANSMISSION_KEY = "einvoicing-transmission";

export function transmissionKey(invoiceId: string) {
  return [EINVOICE_TRANSMISSION_KEY, invoiceId] as const;
}

// Rafraîchissement automatique de la fiche : 30 s, onglet visible seulement, tant que la transmission n'est pas
// terminale (S6, A-20). `refetchOnWindowFocus` garde son défaut TanStack.
export function useInvoiceTransmission(invoiceId: string, enabled: boolean) {
  return useQuery<InvoiceTransmissionLookupDto>({
    queryKey: transmissionKey(invoiceId),
    queryFn: () => api.get<InvoiceTransmissionLookupDto>(`/einvoicing/invoices/${invoiceId}/transmission`),
    enabled,
    refetchInterval: (query) =>
      refetchIntervalMs([query.state.data?.transmission], [query.state.data?.transmission?.collection?.state]),
    refetchIntervalInBackground: false,
  });
}

// Renvoi par l'owner (le serveur reste l'autorité : 403 pour un autre rôle, 409 hors état renvoyable).
export function useRetryTransmission(invoiceId: string) {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (transmissionId) => api.post<void>(`/einvoicing/transmissions/${transmissionId}/retry`),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: transmissionKey(invoiceId) }),
        qc.invalidateQueries({ queryKey: INVOICES_KEY }),
      ]);
    },
  });
}

// Renvoi de la notification d'encaissement par l'owner (403 autre rôle, 409 hors état renvoyable, 404 autre organisation).
// Aucun changement optimiste : la fiche est relue à la fin de la mutation, réussie ou non.
export function useResendCollection(invoiceId: string) {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (transmissionId) => api.post<void>(`/einvoicing/transmissions/${transmissionId}/collection/retry`),
    onSettled: () => qc.invalidateQueries({ queryKey: transmissionKey(invoiceId) }),
  });
}

// Liste des factures : invalide la clé de liste existante toutes les 30 s, onglet visible seulement, tant qu'une
// ligne est non terminale. `entities/invoice/api.ts` n'est pas modifié (décision de planification 06-09).
export function useTransmissionAutoRefresh(rows: readonly (InvoiceTransmissionBadgeDto | null | undefined)[]): void {
  const qc = useQueryClient();
  const intervalMs = refetchIntervalMs(rows);

  useEffect(() => {
    if (intervalMs === false) return undefined;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void qc.invalidateQueries({ queryKey: INVOICES_KEY });
    }, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, qc]);
}
