import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  CurrentTimerResponse,
  StartTimerInput,
  StartTimerResultDto,
  StopTimerResultDto,
  TimerDto,
} from "@kessel/shared";
import { api } from "@/shared/api/client";
import { toast } from "@/shared/ui/sonner";
import { PROFITABILITY_KEY } from "@/entities/profitability/api";
import { isRetryable } from "@/entities/profitability/model";

// Couche data du chrono (couche `entities`). Le serveur est la source de vérité : pas de mise à jour
// optimiste, la réponse de chaque mutation est écrite dans le cache. Les toasts de succès sont émis par
// l'appelant (widget/formulaire) car ils ont besoin de la navigation et du titre du projet précédent.

export const TIMER_KEY = ["timer", "current"] as const;

const TIME_ENTRIES_KEY = ["time-entries"] as const;
const TIMER_REFETCH_INTERVAL_MS = 60_000;

// Surcharge le `refetchOnWindowFocus: false` global d'app.tsx : un chrono démarré dans un autre onglet
// ou sur un autre appareil doit apparaître au retour sur la page.
export function useCurrentTimer() {
  return useQuery({
    queryKey: TIMER_KEY,
    queryFn: () => api.get<CurrentTimerResponse>("/timer/current"),
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: (query) => (query.state.data?.timer ? TIMER_REFETCH_INTERVAL_MS : false),
    staleTime: 0,
    retry: isRetryable,
  });
}

function writeTimer(queryClient: QueryClient, timer: TimerDto | null): void {
  queryClient.setQueryData<CurrentTimerResponse>(TIMER_KEY, { timer });
}

// Une mutation de chrono peut créer une saisie (arrêt) : la grille et la rentabilité sont à rafraîchir.
function invalidateEntries(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: TIME_ENTRIES_KEY });
  void queryClient.invalidateQueries({ queryKey: PROFITABILITY_KEY });
}

// Erreur (409 inclus) : message utilisateur puis recalage sur l'état serveur.
function reportFailure(queryClient: QueryClient, message: string): void {
  toast.error(message);
  void queryClient.invalidateQueries({ queryKey: TIMER_KEY });
}

export function useStartTimer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: StartTimerInput) => api.post<StartTimerResultDto>("/timer/start", input),
    onSuccess: (result) => {
      writeTimer(queryClient, result.timer);
      invalidateEntries(queryClient);
    },
    onError: () => reportFailure(queryClient, "Impossible de démarrer le chrono. Réessayez."),
  });
}

export function usePauseTimer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<TimerDto>("/timer/pause"),
    onSuccess: (timer) => writeTimer(queryClient, timer),
    onError: () => reportFailure(queryClient, "Impossible de mettre le chrono en pause. Réessayez."),
  });
}

export function useResumeTimer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<TimerDto>("/timer/resume"),
    onSuccess: (timer) => writeTimer(queryClient, timer),
    onError: () => reportFailure(queryClient, "Impossible de reprendre le chrono. Réessayez."),
  });
}

export function useStopTimer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<StopTimerResultDto>("/timer/stop"),
    onSuccess: () => {
      writeTimer(queryClient, null);
      invalidateEntries(queryClient);
    },
    onError: () => reportFailure(queryClient, "Impossible d'arrêter le chrono. Réessayez."),
  });
}
