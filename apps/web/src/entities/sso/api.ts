import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateSsoProviderInput, SsoProviderDto, SsoSettingsDto, UpdateSsoProviderInput } from "@nolvi/shared";
import { api } from "@/shared/api/client";
import { isRetryable } from "@/entities/profitability/model";

// Fournisseur SSO de l'org (phase 02.2). GET et écritures réservés à l'owner côté serveur (403).
// Le secret client ne transite jamais en lecture : le DTO ne porte que la fin de l'identifiant client.

export const SSO_SETTINGS_KEY = ["sso-settings"] as const;

// `enabled: isOwner` : un non-owner (ou un rôle encore inconnu, useIsOwner est fail closed) n'envoie aucune requête.
export function ssoSettingsQuery(isOwner: boolean) {
  return {
    queryKey: SSO_SETTINGS_KEY,
    queryFn: () => api.get<SsoSettingsDto>("/orgs/me/sso"),
    enabled: isOwner,
    retry: isRetryable,
  };
}

export function useSsoSettings(isOwner: boolean) {
  return useQuery(ssoSettingsQuery(isOwner));
}

// Création : le DTO renvoyé (adresse de redirection réelle comprise) remplace l'aperçu et alimente la carte de lecture.
export function useCreateSsoProvider() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateSsoProviderInput) => api.post<SsoProviderDto>("/orgs/me/sso", input),
    onSuccess: (provider) => {
      queryClient.setQueryData<SsoSettingsDto>(SSO_SETTINGS_KEY, { provider });
    },
  });
}

// Suppression (204) : la page retombe sur l'état vide, d'où la création redevient possible (D8).
export function useDeleteSsoProvider() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<void>("/orgs/me/sso"),
    onSuccess: () => {
      queryClient.setQueryData<SsoSettingsDto>(SSO_SETTINGS_KEY, { provider: null });
    },
  });
}

// Modification : le serveur renvoie le fournisseur à jour (un corps vide renvoie l'actuel), il remplace le cache.
export function useUpdateSsoProvider() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateSsoProviderInput) => api.patch<SsoProviderDto>("/orgs/me/sso", input),
    onSuccess: (provider) => {
      queryClient.setQueryData<SsoSettingsDto>(SSO_SETTINGS_KEY, { provider });
    },
  });
}
