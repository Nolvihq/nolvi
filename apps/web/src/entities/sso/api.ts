import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  CreateSsoProviderInput,
  PublicSsoConfigDto,
  SsoDomainVerificationDto,
  SsoProviderDto,
  SsoSettingsDto,
  UpdateSsoProviderInput,
} from "@nolvi/shared";
import { ApiError, api } from "@/shared/api/client";
import { publicApi } from "@/shared/api/public-client";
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
      void refreshSsoDomainVerification(queryClient);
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
      void refreshSsoDomainVerification(queryClient);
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
      void refreshSsoDomainVerification(queryClient);
    },
  });
}

// === Preuve DNS des domaines (D9) ===

export const SSO_DOMAIN_VERIFICATION_KEY = ["sso-domain-verification"] as const;

const HTTP_CONFLICT = 409;

// Un 409 (déjà prouvé, jeton expiré) ne se rejoue pas : la page relit le fournisseur ou le jeton elle-même.
function isVerificationRetryable(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status === HTTP_CONFLICT) return false;
  return isRetryable(failureCount, error);
}

// D9 : la route est réservée à l'owner et répond 409 une fois le fournisseur prouvé. La page n'active donc la requête
// que pour l'owner d'un fournisseur non prouvé. Pas de relecture au retour sur l'onglet : la valeur ne change qu'après
// une écriture ou une expiration, que la page traite.
export function ssoDomainVerificationQuery(enabled: boolean) {
  return {
    queryKey: SSO_DOMAIN_VERIFICATION_KEY,
    queryFn: () => api.get<SsoDomainVerificationDto>("/orgs/me/sso/domain-verification"),
    enabled,
    retry: isVerificationRetryable,
    refetchOnWindowFocus: false,
  };
}

export function useSsoDomainVerification(enabled: boolean) {
  return useQuery(ssoDomainVerificationQuery(enabled));
}

/** Vérification des TXT par le serveur : 200 avec le fournisseur relu (domainVerified à jour). */
export function verifySsoDomains(): Promise<SsoProviderDto> {
  return api.post<SsoProviderDto>("/orgs/me/sso/domain-verification/verify");
}

/** Le fournisseur prouvé remplace le cache ; le jeton n'a plus d'usage et sort du cache. */
export function applyVerifiedSsoProvider(queryClient: QueryClient, provider: SsoProviderDto): void {
  queryClient.setQueryData<SsoSettingsDto>(SSO_SETTINGS_KEY, { provider });
  queryClient.removeQueries({ queryKey: SSO_DOMAIN_VERIFICATION_KEY });
}

/**
 * Les noms et la valeur changent avec les domaines, l'identifiant et le jeton : après chaque écriture, le cache est
 * vidé puis relu. Vider (et non seulement invalider) évite d'afficher les enregistrements de l'ancien fournisseur le
 * temps de la relecture, par exemple après une suppression suivie d'une création.
 */
export function refreshSsoDomainVerification(queryClient: QueryClient): Promise<void> {
  return queryClient.resetQueries({ queryKey: SSO_DOMAIN_VERIFICATION_KEY });
}

export function useVerifySsoDomains() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: verifySsoDomains,
    onSuccess: (provider) => applyVerifiedSsoProvider(queryClient, provider),
  });
}

// Config publique de l'écran de connexion : lue sans cookie (publicApi). `providerId` n'est présent que si
// l'instance a exactement un fournisseur (D5). Pas de nouvelle tentative : en cas d'échec l'entrée SSO reste
// simplement masquée et la connexion par mot de passe n'est pas touchée.
export const PUBLIC_SSO_KEY = ["public-sso"] as const;

export function usePublicSso() {
  return useQuery({
    queryKey: PUBLIC_SSO_KEY,
    queryFn: () => publicApi.get<PublicSsoConfigDto>("/public/sso"),
    retry: false,
  });
}
