import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { EInvoicingReadinessDto } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { isRetryable } from "@/entities/profitability/model";

// Couche data de l'état de préparation « prêt pour le 1er septembre 2027 » (EINV-07, D-10 à D-13).
// GET /api/einvoicing/readiness : réservé à l'owner côté serveur (403 sinon). Le verdict est calculé par l'API,
// le web ne le recalcule jamais (D-13). Pas de polling ni de relecture au retour sur la fenêtre
// (refetchOnWindowFocus est faux, app/query-client.ts) : la requête est relue après chaque mutation qui change
// une de ses entrées, soit la connexion (connection-api.ts), l'identité vendeur, la TVA et les clients.

export const EINVOICING_READINESS_KEY = ["einvoicing-readiness"] as const;
const READINESS_PATH = "/einvoicing/readiness";

// `enabled` : faux pour un non-owner ou tant que le rôle charge, aucune requête ne part (D-12, T-07-53).
export function useEInvoicingReadiness(enabled: boolean) {
  return useQuery<EInvoicingReadinessDto>({
    queryKey: EINVOICING_READINESS_KEY,
    queryFn: () => api.get<EInvoicingReadinessDto>(READINESS_PATH),
    enabled,
    retry: isRetryable,
  });
}

// Point d'invalidation unique : à appeler dans l'onSuccess de toute mutation qui change une entrée de la préparation.
export function invalidateEInvoicingReadiness(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: EINVOICING_READINESS_KEY });
}
