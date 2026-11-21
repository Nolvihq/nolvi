import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OrgAiSettingsDto } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { isRetryable } from "@/entities/profitability/model";

// Réglage IA par org et usage du mois. GET ouvert à tous les rôles ; PATCH owner-only côté serveur (403).

export const ORG_AI_KEY = ["org-ai"] as const;

export function useOrgAi() {
  return useQuery({
    queryKey: ORG_AI_KEY,
    queryFn: () => api.get<OrgAiSettingsDto>("/orgs/me/ai"),
    retry: isRetryable,
  });
}

export function useUpdateOrgAi() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => api.patch<OrgAiSettingsDto>("/orgs/me/ai", { enabled }),
    onSuccess: (dto) => {
      queryClient.setQueryData(ORG_AI_KEY, dto);
    },
    // Échec : retour à la valeur serveur.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ORG_AI_KEY });
    },
  });
}
