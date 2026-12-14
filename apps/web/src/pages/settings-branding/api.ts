import { useMutation, useQueryClient } from "@tanstack/react-query";
import { patchOrgSettings } from "../settings-vat/api";

// Couche data de la page /settings/branding (Plan 08-04, PORT-07).
// GET  /api/orgs/me/settings → inclut désormais logo + brandColor (service étendu 08-04).
// PATCH /api/orgs/me/settings → sauvegarde partielle logo + brandColor (owner-only côté serveur).
// Réutilise useOrgSettings (settings-vat/api) — même endpoint, même QUERY_KEY ["org-settings"].

export type { OrgSettings } from "../settings-vat/api";
export { useOrgSettings } from "../settings-vat/api";

export interface UpdateBrandingInput {
  logo?: string;
  brandColor?: string;
}

export interface UpdateBrandingError {
  message: string;
  isBrandColorInvalid: boolean;
}

const QUERY_KEY = ["org-settings"] as const;

export function useUpdateBranding() {
  const qc = useQueryClient();

  return useMutation<unknown, UpdateBrandingError, UpdateBrandingInput>({
    mutationFn: (input) =>
      patchOrgSettings(input, (status, message): UpdateBrandingError => ({
        message,
        isBrandColorInvalid: status === 400 && message.toLowerCase().includes("brand"),
      })),
    onSuccess: (data) => {
      qc.setQueryData(QUERY_KEY, data);
    },
  });
}
