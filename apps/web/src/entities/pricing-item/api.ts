import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { toast } from "@/shared/ui/sonner";
import { i18n } from "@/shared/i18n";
import type { PricingItem, PricingItemFormValues } from "./model";

// Couche data de l'entité PricingItem (couche `entities`). Hooks TanStack Query consommant
// /api/pricing-items via le client typé (credentials:include). Contrat Dialog : mutate ->
// invalidateQueries(["pricing-items"]) -> refetch + toast (langue active) ; onError -> toast.
//
// unitPrice est reçu en string (Decimal au boundary, Pitfall 2) : affiché via format.ts, jamais recalculé.
// La SAISIE (Input number) produit un number validé zod -> envoyé tel quel au POST/PATCH ; unit vide
// -> null (le DTO serveur accepte null).

const PRICING_KEY = ["pricing-items"] as const;

function toPayload(values: PricingItemFormValues) {
  return {
    name: values.name,
    unitPrice: values.unitPrice,
    unit: values.unit ?? null,
  };
}

export function usePricingItems() {
  return useQuery({
    queryKey: PRICING_KEY,
    queryFn: () => api.get<PricingItem[]>("/pricing-items"),
  });
}

export function useCreatePricingItem(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: PricingItemFormValues) =>
      api.post<PricingItem>("/pricing-items", toPayload(values)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: PRICING_KEY });
      toast.success(i18n.t("pricing:toast.created"));
      onSuccess?.();
    },
    onError: () => toast.error(i18n.t("pricing:toast.save_error")),
  });
}

export function useUpdatePricingItem(id: string, onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (values: PricingItemFormValues) =>
      api.patch<PricingItem>(`/pricing-items/${id}`, toPayload(values)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: PRICING_KEY });
      toast.success(i18n.t("pricing:toast.updated"));
      onSuccess?.();
    },
    onError: () => toast.error(i18n.t("pricing:toast.save_error")),
  });
}

export function useDeletePricingItem(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<void>(`/pricing-items/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: PRICING_KEY });
      toast.success(i18n.t("pricing:toast.deleted"));
      onSuccess?.();
    },
    onError: () => toast.error(i18n.t("pricing:toast.delete_error")),
  });
}
