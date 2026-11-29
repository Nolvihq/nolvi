import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MonthlyExportSettingsDto, OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { isRetryable } from "@/entities/profitability/model";
import { exportsRefetchInterval } from "./model";

// Exports de l'organisation (owner seulement côté API : 403 pour les autres rôles).
// Le téléchargement n'est pas une requête du web : c'est un lien vers la route authentifiée par cookie.

export const ORG_EXPORTS_KEY = ["org-exports"] as const;

/** Route authentifiée (cookie de session, même origine) : ni URL présignée ni jeton. */
export function exportDownloadHref(id: string): string {
  return `/api/orgs/me/exports/${encodeURIComponent(id)}/download`;
}

export function useOrgExports() {
  return useQuery({
    queryKey: ORG_EXPORTS_KEY,
    queryFn: () => api.get<OrgExportListDto>("/orgs/me/exports"),
    retry: isRetryable,
    // 5 s uniquement tant qu'un export est PENDING ou RUNNING (U-09, T-04-85).
    refetchInterval: (query) => exportsRefetchInterval(query.state.data),
  });
}

export function useRequestExport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<OrgExportDto>("/orgs/me/exports"),
    // Succès comme 409 EXPORT_IN_PROGRESS : la liste dit l'état réel.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ORG_EXPORTS_KEY }),
  });
}

export function useSetMonthlyExport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => api.patch<MonthlyExportSettingsDto>("/orgs/me/invoice-export", { enabled }),
    onSuccess: (monthly) => {
      queryClient.setQueryData<OrgExportListDto>(ORG_EXPORTS_KEY, (list) => (list ? { ...list, monthly } : list));
    },
    // Échec : retour à la valeur serveur.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ORG_EXPORTS_KEY });
    },
  });
}

export function useRerunMonthlyExport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (period: string) => api.post<OrgExportDto>("/orgs/me/invoice-exports", { period }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ORG_EXPORTS_KEY }),
  });
}
