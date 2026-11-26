import { useQuery } from "@tanstack/react-query";
import type { EInvoicingReadinessDto } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { isRetryable } from "@/entities/profitability/model";

// Couche data de l'état de préparation « prêt pour le 1er septembre 2027 » (EINV-07, D-10 à D-13).
// GET /api/einvoicing/readiness : réservé à l'owner côté serveur (403 sinon). Le verdict est calculé par l'API,
// le web ne le recalcule jamais (D-13). Pas de polling : relecture au retour sur la fenêtre (défaut TanStack)
// et après chaque mutation de la connexion (connection-api.ts).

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
