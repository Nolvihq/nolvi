import { useMutation, useQuery } from "@tanstack/react-query";
import type { McpConsentContextDto, McpConsentDecision, McpConsentResult } from "@kessel/shared";
import { api } from "@/shared/api/client";

// Couche data du consentement OAuth (couche `entities`). La requête de /consent est signée par le serveur
// d'autorisation et porte des clés répétées (`ba_param`) : elle est transmise telle quelle (chaîne brute),
// jamais reconstruite depuis un objet, sinon la signature ne se vérifie plus.

function rawQuery(search: string): string {
  return search.startsWith("?") ? search.slice(1) : search;
}

export function useConsentContext(search: string, enabled = true) {
  const query = rawQuery(search);
  return useQuery({
    queryKey: ["mcp", "consent-context", query],
    queryFn: () => api.get<McpConsentContextDto>(`/mcp/consent-context?${query}`),
    enabled: enabled && query !== "",
    // Une demande refusée par le serveur (invalide, sans org) ne se corrige pas en réessayant.
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useConsentDecision() {
  return useMutation({
    mutationFn: ({ search, ...decision }: McpConsentDecision & { search: string }) =>
      api.post<McpConsentResult>("/mcp/consent", { ...decision, query: rawQuery(search) }),
  });
}
