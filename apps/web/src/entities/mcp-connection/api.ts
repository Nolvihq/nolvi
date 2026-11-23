import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  McpConnectionDto,
  McpConsentContextDto,
  McpConsentDecision,
  McpConsentResult,
  McpSettingsDto,
} from "@kessel/shared";
import { api } from "@/shared/api/client";
import { toast } from "@/shared/ui/sonner";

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

// Page « Assistants connectés » (D-04, D-05). Le serveur filtre la liste par rôle et reste l'autorité (403, 404).

export const MCP_CONNECTIONS_KEY = ["mcp-connections"] as const;
export const MCP_SETTINGS_KEY = ["mcp-settings"] as const;

export function useMcpConnections() {
  return useQuery({
    queryKey: MCP_CONNECTIONS_KEY,
    queryFn: () => api.get<McpConnectionDto[]>("/settings/mcp-connections"),
  });
}

export function useRevokeMcpConnection(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<void>(`/settings/mcp-connections/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: MCP_CONNECTIONS_KEY });
      toast.success("Connexion révoquée.");
      onSuccess?.();
    },
    onError: () => toast.error("Impossible de révoquer la connexion. Réessayez."),
  });
}

export function useMcpSettings() {
  return useQuery({
    queryKey: MCP_SETTINGS_KEY,
    queryFn: () => api.get<McpSettingsDto>("/settings/mcp"),
  });
}

export function useUpdateMcpSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => api.patch<McpSettingsDto>("/settings/mcp", { enabled }),
    onSuccess: (dto, enabled) => {
      queryClient.setQueryData(MCP_SETTINGS_KEY, dto);
      toast.success(
        enabled
          ? "Assistants connectés activés pour votre organisation."
          : "Assistants connectés désactivés pour votre organisation.",
      );
    },
    // Échec : retour à la valeur serveur.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: MCP_SETTINGS_KEY });
      toast.error("Impossible de modifier le réglage. Réessayez.");
    },
  });
}
