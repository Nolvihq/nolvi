import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  McpConnectionDto,
  McpConsentContextDto,
  McpConsentDecision,
  McpConsentResult,
  McpSettingsDto,
} from "@kessel/shared";
import { ApiError, api } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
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

const HTTP_NOT_FOUND = 404;

// Échec de révocation : la liste est toujours rafraîchie. Un 404 (le serveur répond pareil pour une connexion
// inconnue) signifie que la ligne a déjà disparu, révoquée ailleurs : le but est atteint, le dialogue se ferme au
// lieu de rester bloqué sur une ligne qui n'existe plus.
export function handleRevokeError(error: unknown, queryClient: QueryClient, onGone?: () => void): void {
  void queryClient.invalidateQueries({ queryKey: MCP_CONNECTIONS_KEY });
  if (error instanceof ApiError && error.status === HTTP_NOT_FOUND) {
    toast.info(i18n.t("consent:connection.already_revoked"));
    onGone?.();
    return;
  }
  toast.error(i18n.t("consent:errors.revoke_failed"));
}

export function useRevokeMcpConnection(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<void>(`/settings/mcp-connections/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: MCP_CONNECTIONS_KEY });
      toast.success(i18n.t("consent:connection.revoked"));
      onSuccess?.();
    },
    onError: (error) => handleRevokeError(error, queryClient, onSuccess),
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
        enabled ? i18n.t("consent:connection.settings_enabled") : i18n.t("consent:connection.settings_disabled"),
      );
    },
    // Échec : retour à la valeur serveur.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: MCP_SETTINGS_KEY });
      toast.error(i18n.t("consent:errors.settings_failed"));
    },
  });
}
