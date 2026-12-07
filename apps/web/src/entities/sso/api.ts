import { useQuery } from "@tanstack/react-query";
import type { SsoSettingsDto } from "@nolvi/shared";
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
