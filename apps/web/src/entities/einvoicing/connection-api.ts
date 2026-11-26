import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConnectEInvoiceInput, EInvoiceConnectionDto } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { EINVOICING_READINESS_KEY } from "./readiness-api";

// Couche data de la connexion à la plateforme agréée (EINV-01, D-12).
// GET / PUT / DELETE /api/einvoicing/connection, POST /api/einvoicing/connection/test : toutes réservées à l'owner.
// Le DTO de lecture ne porte ni identifiant ni secret (D-05). Les mutations ont `gcTime: 0` : aucune variable
// de mutation (donc aucun secret) ne reste dans le cache de TanStack (T-06-534) ; la page appelle aussi `reset()`.

export const EINVOICE_CONNECTION_KEY = ["einvoicing-connection"] as const;
const CONNECTION_PATH = "/einvoicing/connection";

// `enabled` : faux pour un non-owner, aucune requête de lecture ne part (le serveur répondrait 403 de toute façon).
export function useEInvoiceConnection(enabled: boolean) {
  return useQuery<EInvoiceConnectionDto>({
    queryKey: EINVOICE_CONNECTION_KEY,
    queryFn: () => api.get<EInvoiceConnectionDto>(CONNECTION_PATH),
    enabled,
  });
}

// L'état de préparation dépend de la connexion : chaque mutation le relit pour que les deux cartes s'accordent (D-13).
export function useConnectEInvoice() {
  const qc = useQueryClient();
  return useMutation<EInvoiceConnectionDto, Error, ConnectEInvoiceInput>({
    mutationFn: (input) => api.put<EInvoiceConnectionDto>(CONNECTION_PATH, input),
    onSuccess: (dto) => {
      qc.setQueryData(EINVOICE_CONNECTION_KEY, dto);
      return qc.invalidateQueries({ queryKey: EINVOICING_READINESS_KEY });
    },
    gcTime: 0,
  });
}

// Un test échoué note l'échec côté serveur (date, résultat) : on relit la connexion dans tous les cas.
export function useTestEInvoice() {
  const qc = useQueryClient();
  return useMutation<EInvoiceConnectionDto, Error, void>({
    mutationFn: () => api.post<EInvoiceConnectionDto>(`${CONNECTION_PATH}/test`),
    onSuccess: (dto) => {
      qc.setQueryData(EINVOICE_CONNECTION_KEY, dto);
      return qc.invalidateQueries({ queryKey: EINVOICING_READINESS_KEY });
    },
    onError: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: EINVOICE_CONNECTION_KEY }),
        qc.invalidateQueries({ queryKey: EINVOICING_READINESS_KEY }),
      ]),
    gcTime: 0,
  });
}

// Le retour de la promesse d'invalidation fait attendre la relecture avant la résolution de la mutation.
export function useDisconnectEInvoice() {
  const qc = useQueryClient();
  return useMutation<void, Error, void>({
    mutationFn: () => api.del<void>(CONNECTION_PATH),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: EINVOICE_CONNECTION_KEY }),
        qc.invalidateQueries({ queryKey: EINVOICING_READINESS_KEY }),
      ]),
    gcTime: 0,
  });
}
