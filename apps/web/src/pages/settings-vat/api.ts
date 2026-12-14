import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateEInvoicingReadiness } from "@/entities/einvoicing/readiness-api";

// Couche data de la page /settings/vat (Plan 07-05).
// GET  /api/orgs/me/settings → lecture des paramètres TVA + localisation de l'org.
// PATCH /api/orgs/me/settings → sauvegarde (owner-only côté serveur — 403 si viewer).

export interface OrgSettings {
  vatRegime: "FRANCHISE" | "NORMAL" | "INTRACOM" | null;
  vatNumber: string | null;
  country: string | null;
  defaultLocale: "fr" | "en" | null;
  // Branding (08-04, PORT-07) — renvoyés par le même endpoint GET /api/orgs/me/settings.
  logo: string | null;
  brandColor: string | null;
  // D-07 : taux de TVA par défaut de l'org, string Decimal ("0.2000").
  defaultVatRate: string;
}

export interface UpdateOrgSettingsInput {
  vatRegime?: "FRANCHISE" | "NORMAL" | "INTRACOM";
  vatNumber?: string;
  country?: string;
  defaultLocale?: "fr" | "en";
  // Fraction 0..1 (TAUX uniquement, jamais un montant).
  defaultVatRate?: number;
}

const QUERY_KEY = ["org-settings"] as const;

export function useOrgSettings() {
  return useQuery<OrgSettings>({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const res = await fetch("/api/orgs/me/settings", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load org settings");
      return res.json() as Promise<OrgSettings>;
    },
  });
}

// PATCH /api/orgs/me/settings partagé avec la page branding : `toError` transforme (statut, message du serveur)
// en l'erreur typée de l'appelant.
export async function patchOrgSettings<TError>(
  input: object,
  toError: (status: number, message: string) => TError,
): Promise<OrgSettings> {
  const res = await fetch("/api/orgs/me/settings", {
    method: "PATCH",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { message?: string | string[] };
    const rawMessage = Array.isArray(body.message) ? body.message[0] : (body.message ?? "");
    throw toError(res.status, typeof rawMessage === "string" ? rawMessage : "Unknown error");
  }

  return res.json() as Promise<OrgSettings>;
}

export interface UpdateOrgSettingsError {
  message: string;
  isVatNumberInvalid: boolean;
  isDefaultVatRateInvalid: boolean;
}

export function useUpdateOrgSettings() {
  const qc = useQueryClient();

  return useMutation<OrgSettings, UpdateOrgSettingsError, UpdateOrgSettingsInput>({
    mutationFn: (input) =>
      patchOrgSettings(input, (status, message): UpdateOrgSettingsError => {
        // defaultVatRate contient "vat" : l'exclure du test n° TVA pour ne pas confondre les deux erreurs.
        const isDefaultVatRateInvalid = status === 400 && message.includes("defaultVatRate");
        const isVatNumberInvalid =
          status === 400 && !isDefaultVatRateInvalid && message.toLowerCase().includes("vat");
        return { message, isVatNumberInvalid, isDefaultVatRateInvalid };
      }),
    onSuccess: (data) => {
      qc.setQueryData(QUERY_KEY, data);
      // Régime et numéro de TVA sont des entrées de l'état de préparation.
      void invalidateEInvoicingReadiness(qc);
    },
  });
}
