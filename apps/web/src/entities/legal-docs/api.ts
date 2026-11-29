import { useQuery } from "@tanstack/react-query";
import type { LegalDocumentDto } from "@kessel/shared";
import { publicApi } from "@/shared/api/public-client";

// Textes légaux publics (CGU, confidentialité) : lus sans cookie (publicApi, credentials "omit",
// T-04-65) sur `GET /api/public/legal/:slug`. Le contenu vient de l'API, jamais écrit en dur côté web.
export type LegalSlug = "cgu" | "confidentialite";

export const LEGAL_DOCUMENT_KEY = (slug: LegalSlug) => ["legal-document", slug] as const;

export function useLegalDocument(slug: LegalSlug) {
  return useQuery({
    queryKey: LEGAL_DOCUMENT_KEY(slug),
    queryFn: () => publicApi.get<LegalDocumentDto>(`/public/legal/${slug}`),
    retry: 1,
  });
}
