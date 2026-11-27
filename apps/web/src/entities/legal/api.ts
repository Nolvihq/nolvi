import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { invalidateEInvoicingReadiness } from "@/entities/einvoicing/readiness-api";
import { INVOICES_KEY } from "@/entities/invoice/api";
import { isRetryable } from "@/entities/profitability/model";
import type { OperationCategory } from "@kessel/shared";
import type { SellerLegalForm } from "./model";

// Identité légale vendeur (SIRET + adresse + réforme). Même clé que settings-vat pour partager le cache.
// GET ouvert à tous les membres ; PATCH réservé owner côté serveur (403).

export const ORG_SETTINGS_KEY = ["org-settings"] as const;

export interface OrgLegalIdentity {
  siret: string | null;
  legalStreet: string | null;
  legalPostalCode: string | null;
  legalCity: string | null;
  legalCountry: string | null;
  vatRegime: string | null;
  vatNumber: string | null;
  defaultVatRate: string;
  contactEmail: string | null;
  vatOnDebits: boolean;
  defaultOperationCategory: OperationCategory;
  routingAddress: string | null;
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
    mutationFn: (values: Omit<SellerLegalForm, "siret"> & { siret?: string; contactEmail: string }) =>
      api.patch<OrgLegalIdentity>("/orgs/me/settings", {
        siret: values.siret, // omis s'il est inchangé (un SIRET hérité à 9 chiffres est rejeté par le serveur)
        legalStreet: values.legalStreet,
        legalPostalCode: values.legalPostalCode,
        legalCity: values.legalCity,
        legalCountry: values.legalCountry,
        defaultOperationCategory: values.defaultOperationCategory,
        vatOnDebits: values.vatOnDebits,
        routingAddress: values.routingAddress, // "" efface (le DTO convertit en null)
        contactEmail: values.contactEmail, // "" efface (owner-only côté serveur)
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
      queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
      // SIRET, adresse et adresse de routage sont des entrées de l'état de préparation.
      void invalidateEInvoicingReadiness(queryClient);
    },
  });
}
