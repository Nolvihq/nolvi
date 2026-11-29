import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SubmitWeekInput,
  SubmitWeekResultDto,
  TeamMemberDto,
  TimeEntryDto,
  TimeEntryInput,
  TimeEntryViewDto,
} from "@kessel/shared";
import { api } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { toast } from "@/shared/ui/sonner";
import { PROFITABILITY_KEY } from "@/entities/profitability/api";
import { isForbidden, isRetryable } from "@/entities/profitability/model";
import { refusalMessage } from "./model";

// Couche data des saisies de temps (couche `entities`). Le serveur reste l'autorité (verrous, rôles) :
// pas de mise à jour optimiste, chaque mutation invalide la grille et la rentabilité.

export const TIME_ENTRIES_KEY = ["time-entries"] as const;

const STALE_TIME_MS = 30_000;

export interface TimeEntriesParams {
  userId?: string;
  from: string;
  to: string;
}

// `api.get` n'accepte que des chaînes : `userId` n'est inclus que s'il est défini.
export function useTimeEntries(params: TimeEntriesParams) {
  const query: Record<string, string> = { from: params.from, to: params.to };
  if (params.userId !== undefined) query.userId = params.userId;
  return useQuery({
    queryKey: [...TIME_ENTRIES_KEY, { userId: params.userId ?? "me", from: params.from, to: params.to }],
    queryFn: () => api.get<TimeEntryViewDto[]>("/time-entries", query),
    staleTime: STALE_TIME_MS,
    placeholderData: keepPreviousData,
    retry: isRetryable,
  });
}

export function useApprovals(enabled: boolean) {
  return useQuery({
    queryKey: [...TIME_ENTRIES_KEY, "approvals"],
    queryFn: () => api.get<TimeEntryViewDto[]>("/time-entries/approvals"),
    enabled,
    staleTime: STALE_TIME_MS,
    retry: isRetryable,
  });
}

export function useTeamMembers(enabled: boolean) {
  return useQuery({
    queryKey: [...TIME_ENTRIES_KEY, "members"],
    queryFn: () => api.get<TeamMemberDto[]>("/time-entries/members"),
    enabled,
    staleTime: STALE_TIME_MS,
    retry: isRetryable,
  });
}

// Une saisie change la grille, les approbations en attente et les chiffres de rentabilité.
export function useInvalidateTimeEntries(): () => Promise<void> {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: TIME_ENTRIES_KEY }),
      queryClient.invalidateQueries({ queryKey: PROFITABILITY_KEY }),
    ]);
  };
}

function useRefreshAfterMutation(): () => void {
  const invalidate = useInvalidateTimeEntries();
  return () => void invalidate();
}

// Code de refus connu = son texte ; 403 = verrou/statut/auteur (D-12) ; sinon message propre à l'action.
function failureMessage(error: unknown, fallback: string): string {
  return refusalMessage(error) ?? (isForbidden(error) ? i18n.t("time-entry:toasts.locked") : fallback);
}

export function useCreateTimeEntry() {
  const refresh = useRefreshAfterMutation();
  return useMutation({
    mutationFn: (input: TimeEntryInput) => api.post<TimeEntryDto>("/time-entries", input),
    onSuccess: refresh,
    onError: (error) => toast.error(failureMessage(error, i18n.t("time-entry:toasts.save_failed"))),
  });
}

export interface UpdateTimeEntryVars {
  id: string;
  patch: Partial<TimeEntryInput>;
}

export function useUpdateTimeEntry() {
  const refresh = useRefreshAfterMutation();
  return useMutation({
    mutationFn: ({ id, patch }: UpdateTimeEntryVars) => api.patch<TimeEntryDto>(`/time-entries/${id}`, patch),
    onSuccess: refresh,
    onError: (error) => {
      toast.error(failureMessage(error, i18n.t("time-entry:toasts.save_failed")));
      refresh();
    },
  });
}

export function useDeleteTimeEntry() {
  const refresh = useRefreshAfterMutation();
  return useMutation({
    mutationFn: (id: string) => api.del<void>(`/time-entries/${id}`),
    onSuccess: () => {
      toast.success(i18n.t("time-entry:toasts.deleted"));
      refresh();
    },
    onError: (error) => {
      toast.error(failureMessage(error, i18n.t("time-entry:toasts.delete_failed")));
      refresh();
    },
  });
}

export function useSubmitTimeEntry() {
  const refresh = useRefreshAfterMutation();
  return useMutation({
    mutationFn: (id: string) => api.patch<TimeEntryDto>(`/time-entries/${id}/submit`),
    onSuccess: () => {
      toast.success(submittedMessage(1));
      refresh();
    },
    onError: (error) => {
      toast.error(failureMessage(error, i18n.t("time-entry:toasts.submit_failed")));
      refresh();
    },
  });
}

function submittedMessage(count: number): string {
  if (count === 0) return i18n.t("time-entry:toasts.submitted_none");
  return i18n.t("time-entry:toasts.submitted", { count });
}

export function useSubmitWeek() {
  const refresh = useRefreshAfterMutation();
  return useMutation({
    mutationFn: (input: SubmitWeekInput) => api.post<SubmitWeekResultDto>("/time-entries/submit-week", input),
    onSuccess: (result) => {
      toast.success(submittedMessage(result.submitted));
      refresh();
    },
    onError: (error) => {
      toast.error(failureMessage(error, i18n.t("time-entry:toasts.submit_week_failed")));
      refresh();
    },
  });
}

// Fonctions simples pour l'exécution par lots (`runInBatches`) de l'onglet « À approuver » : le toast de
// synthèse et l'invalidation sont gérés par l'appelant, une fois le lot terminé.
export function approveTimeEntry(id: string): Promise<TimeEntryDto> {
  return api.patch<TimeEntryDto>(`/time-entries/${id}/approve`);
}

export function rejectTimeEntry(id: string): Promise<TimeEntryDto> {
  return api.patch<TimeEntryDto>(`/time-entries/${id}/reject`);
}
