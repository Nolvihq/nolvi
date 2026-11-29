import { useQuery } from "@tanstack/react-query";
import type { FirstRunChecklistDto } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { isRetryable } from "@/entities/profitability/model";

// Checklist de premier lancement : état réel de l'org, calculé par l'API (D-14). Lecture seule.
// `instance` n'est renseigné par l'API que pour l'owner d'une instance fermée (filtrage serveur).

export const FIRST_RUN_CHECKLIST_KEY = ["first-run-checklist"] as const;

export function useFirstRunChecklist() {
  return useQuery({
    queryKey: FIRST_RUN_CHECKLIST_KEY,
    queryFn: () => api.get<FirstRunChecklistDto>("/orgs/me/checklist"),
    retry: isRetryable,
  });
}
