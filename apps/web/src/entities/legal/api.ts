import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { INVOICES_KEY } from "@/entities/invoice/api";
import { isRetryable } from "@/entities/profitability/model";
import type { SellerLegalForm } from "./model";

// Identité légale vendeur (SIREN + adresse). Même clé que settings-vat pour partager le cache.
// GET ouvert à tous les membres ; PATCH réservé owner côté serveur (403).

export const ORG_SETTINGS_KEY = ["org-settings"] as const;

export interface OrgLegalIdentity {
  siren: string | null;
  legalStreet: string | null;
  legalPostalCode: string | null;
  legalCity: string | null;
  legalCountry: string | null;
  vatRegime: string | null;
  defaultVatRate: string;
}

export function useOrgLegalIdentity() {
  return useQuery({
    queryKey: ORG_SETTINGS_KEY,
    queryFn: () => api.get<OrgLegalIdentity>("/orgs/me/settings"),
    retry: isRetryable,
  });
}

export function useUpdateOrgLegalIdentity() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: SellerLegalForm) =>
      api.patch<OrgLegalIdentity>("/orgs/me/settings", {
        siren: values.siren,
        legalStreet: values.legalStreet,
        legalPostalCode: values.legalPostalCode,
        legalCity: values.legalCity,
        legalCountry: values.legalCountry,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
      queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
    },
  });
}
