import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { isTermsPendingError } from "@/shared/api/client";
import { ACCESS_STATE_KEY } from "@/entities/access/api";

// Client TanStack unique de l'app. Un 403 TERMS_PENDING (garde API des CGU, RGPD-03) signifie que l'état d'accès
// affiché est périmé : on l'invalide pour qu'AccessGate le relise et rende l'écran bloquant. L'API exempte
// `GET /me/access`, qui ne peut donc pas déclencher cette invalidation à son tour (pas de boucle) ; une requête
// refusée pour ce motif n'est pas rejouée.
export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (error) => invalidateAccessOnTermsPending(client, error) }),
    mutationCache: new MutationCache({ onError: (error) => invalidateAccessOnTermsPending(client, error) }),
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: (failureCount, error) => !isTermsPendingError(error) && failureCount < 1,
      },
    },
  });
  return client;
}

function invalidateAccessOnTermsPending(client: QueryClient, error: unknown): void {
  if (isTermsPendingError(error)) void client.invalidateQueries({ queryKey: ACCESS_STATE_KEY });
}
