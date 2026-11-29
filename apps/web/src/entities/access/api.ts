import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AcceptLegalInput, AccessStateDto, PendingTerm } from "@kessel/shared";
import { api } from "@/shared/api/client";
import { FIRST_RUN_CHECKLIST_KEY } from "@/entities/checklist/api";
import { invalidateEInvoicingReadiness } from "@/entities/einvoicing/readiness-api";
import { ORG_SETTINGS_KEY, type OrgLegalIdentity } from "@/entities/legal/api";

// État d'accès de l'utilisateur (textes en attente, assistant) et mutations de l'assistant d'onboarding.
// La garde web est de l'UX : l'API reste l'autorité (plan 04-11).

export const ACCESS_STATE_KEY = ["access-state"] as const;

export function useAccessState() {
  return useQuery({
    queryKey: ACCESS_STATE_KEY,
    queryFn: () => api.get<AccessStateDto>("/me/access"),
  });
}

export function useAcceptLegal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (documents: PendingTerm[]) =>
      api.post<AccessStateDto>("/me/legal-acceptances", { documents } satisfies AcceptLegalInput),
    onSuccess: (state) => queryClient.setQueryData(ACCESS_STATE_KEY, state),
  });
}

/** Réglages lus par l'assistant : même endpoint et même clé que les pages de réglages. */
export type OnboardingSettings = OrgLegalIdentity & {
  logo: string | null;
  brandColor: string | null;
  defaultLocale?: string | null;
};

export function useOnboardingSettings(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ORG_SETTINGS_KEY,
    queryFn: () => api.get<OnboardingSettings>("/orgs/me/settings"),
  });
}

export function useUpdateOrgName() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.patch<unknown>("/orgs/me/settings", { name }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
      void queryClient.invalidateQueries({ queryKey: ACCESS_STATE_KEY });
    },
  });
}

/** Corps partiel de l'assistant (écrans 2 et 3) : seuls les champs saisis sont envoyés. */
export interface OnboardingSettingsPatch {
  siret?: string;
  legalStreet?: string;
  legalPostalCode?: string;
  legalCity?: string;
  legalCountry?: string;
  defaultOperationCategory?: string;
  vatRegime?: string;
  logo?: string;
  brandColor?: string;
}

export function usePatchOrgSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: OnboardingSettingsPatch) => api.patch<unknown>("/orgs/me/settings", patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
      void queryClient.invalidateQueries({ queryKey: FIRST_RUN_CHECKLIST_KEY });
      // SIRET, adresse et régime de TVA saisis par l'assistant sont des entrées de l'état de préparation.
      void invalidateEInvoicingReadiness(queryClient);
    },
  });
}

export function useCompleteOnboarding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<AccessStateDto>("/orgs/me/onboarding/complete"),
    onSuccess: (state) => queryClient.setQueryData(ACCESS_STATE_KEY, state),
  });
}
