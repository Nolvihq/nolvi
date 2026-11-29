import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  DateWindow,
  MemberProfileDto,
  OccupancyDto,
  ProjectProfitabilityDto,
  RevenueDto,
} from "@kessel/shared";
import { api } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { toast } from "@/shared/ui/sonner";
import { isRetryable, type MemberProfileFormValues } from "./model";

// Couche data de l'entité Rentabilité (couche `entities`). Hooks TanStack Query sur /api/profitability/*.
// Tous les endpoints sont owner-only : un 403 est une issue normale (état « Réservé au propriétaire »),
// donc jamais de nouvel essai sur 400/403 (`isRetryable`). Les clés incluent from/to : changer de période
// relance la requête, `keepPreviousData` évite le clignotement du graphique pendant le refetch.

export const PROFITABILITY_KEY = ["profitability"] as const;

const STALE_TIME_MS = 60_000;

export function useProjectsProfitability() {
  return useQuery({
    queryKey: [...PROFITABILITY_KEY, "projects"],
    queryFn: () => api.get<ProjectProfitabilityDto[]>("/profitability/projects"),
    staleTime: STALE_TIME_MS,
    retry: isRetryable,
  });
}

export function useProjectProfitability(projectId: string) {
  return useQuery({
    queryKey: [...PROFITABILITY_KEY, "projects", projectId],
    queryFn: () => api.get<ProjectProfitabilityDto>(`/profitability/projects/${projectId}`),
    staleTime: STALE_TIME_MS,
    retry: isRetryable,
  });
}

export function useRevenue(window: DateWindow | null) {
  return useQuery({
    queryKey: [...PROFITABILITY_KEY, "revenue", window?.from, window?.to],
    queryFn: () => api.get<RevenueDto>("/profitability/revenue", { from: window!.from, to: window!.to }),
    enabled: window !== null,
    staleTime: STALE_TIME_MS,
    placeholderData: keepPreviousData,
    retry: isRetryable,
  });
}

export function useOccupancy(window: DateWindow | null) {
  return useQuery({
    queryKey: [...PROFITABILITY_KEY, "occupancy", window?.from, window?.to],
    queryFn: () => api.get<OccupancyDto>("/profitability/occupancy", { from: window!.from, to: window!.to }),
    enabled: window !== null,
    staleTime: STALE_TIME_MS,
    placeholderData: keepPreviousData,
    retry: isRetryable,
  });
}

// Le coût et la capacité d'un membre changent l'occupation ET la marge des projets : on invalide tout
// le préfixe `profitability`. Erreur : le Dialog reste ouvert (onSuccess non appelé).
export function useUpdateMemberProfile(userId: string, onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: MemberProfileFormValues) =>
      api.put<MemberProfileDto>(`/profitability/members/${userId}`, values),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...PROFITABILITY_KEY] });
      toast.success(i18n.t("profitability:member.saved"));
      onSuccess?.();
    },
    onError: () => toast.error(i18n.t("profitability:member.save_error")),
  });
}
