import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { toast } from "@/shared/ui/sonner";
import type { ClientOrg, ClientOrgFormValues } from "./model";
import { invalidateEInvoicingReadiness } from "@/entities/einvoicing/readiness-api";
import { INVOICES_KEY } from "@/entities/invoice/api";
import type { ClientOrgPatch } from "@/entities/legal/model";
import type { ClientOrgOverviewDto, ContactOverviewDto } from "@kessel/shared";

// Couche data de l'entité ClientOrg (couche `entities`). Hooks TanStack Query consommant
// /api/client-orgs et les endpoints overview via le client typé (credentials:include).
// Contrat : mutate -> invalidateQueries(["client-orgs"]) -> refetch + toast ; onError -> toast.

export const CLIENT_ORGS_KEY = ["client-orgs"] as const;

export function useClientOrgs() {
  return useQuery({
    queryKey: CLIENT_ORGS_KEY,
    queryFn: () => api.get<ClientOrg[]>("/client-orgs"),
  });
}

export function useCreateClientOrg(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: ClientOrgFormValues) =>
      api.post<ClientOrg>("/client-orgs", { name: values.name }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CLIENT_ORGS_KEY });
      // Un nouveau client (France, sans SIREN) entre dans le décompte `frenchWithoutSiren` de l'état de préparation.
      void invalidateEInvoicingReadiness(queryClient);
      toast.success(i18n.t("organisations:client_org.toast.created"));
      onSuccess?.();
    },
    onError: () => toast.error(i18n.t("organisations:client_org.toast.save_failed")),
  });
}

export function useClientOrgOverview(id: string) {
  return useQuery({
    queryKey: [...CLIENT_ORGS_KEY, id, "overview"] as const,
    queryFn: () => api.get<ClientOrgOverviewDto>(`/client-orgs/${id}/overview`),
    enabled: Boolean(id),
  });
}

export function useContactOverview(id: string) {
  return useQuery({
    queryKey: ["contacts", id, "overview"] as const,
    queryFn: () => api.get<ContactOverviewDto>(`/contacts/${id}/overview`),
    enabled: Boolean(id),
  });
}

// Mise à jour de l'identité acheteur (adresse, pays, SIREN). Sans toast : l'écran choisit la copie.
export function useUpdateClientOrg(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: ClientOrgPatch) => api.patch<ClientOrg>(`/client-orgs/${id}`, patch),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CLIENT_ORGS_KEY });
      queryClient.invalidateQueries({ queryKey: [...CLIENT_ORGS_KEY, id, "overview"] });
      queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
      // SIREN, pays et statut d'entité publique du client sont des entrées de l'état de préparation.
      void invalidateEInvoicingReadiness(queryClient);
    },
  });
}
