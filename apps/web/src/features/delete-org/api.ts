import { useMutation, type QueryClient } from "@tanstack/react-query";
import type { DeleteOrgInput } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { ORG_EXPORTS_KEY } from "@/entities/org-exports/api";

// `POST /api/orgs/me/deletion` : 204, ou un refus par code (plan 19). Aucune mise en cache à mettre à jour :
// au succès, le web se déconnecte et quitte l'application.
// `gcTime: 0` : la variable de la mutation est le mot de passe ; TanStack la garderait 5 min dans le MutationCache
// après un échec. Le dialogue appelle aussi `reset()` à sa fermeture.
export const deleteOrgMutationOptions = {
  mutationFn: (input: DeleteOrgInput) => api.post<void>("/orgs/me/deletion", input),
  gcTime: 0,
};

export function useDeleteOrg() {
  return useMutation(deleteOrgMutationOptions);
}

/**
 * Relit la liste des exports. `refetchOnWindowFocus` est désactivé et la liste ne se rafraîchit que pendant un
 * export en cours : sans cet appel, `deletionExportReady` resterait faux après le téléchargement (plan 22).
 */
export function refreshOrgExports(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ORG_EXPORTS_KEY });
}
