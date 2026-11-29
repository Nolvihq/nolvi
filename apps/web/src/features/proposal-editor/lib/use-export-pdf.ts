import { useState } from "react";
import { i18n } from "@/shared/i18n";
import { api } from "@/shared/api/client";
import { toast } from "@/shared/ui/sonner";
import { pdfExportErrorMessage } from "@/entities/org-ai/model";

// useExportPdf — déclenche l'export PDF (PROP-07). Contrat 03-UI-SPEC :
// 1. flush l'autosave AVANT la requête (le PDF rend l'état PERSISTÉ, jamais des edits en mémoire — Pitfall 4).
// 2. GET /api/proposals/:id/pdf en blob (credentials:include) -> download via <a download>.
// 3. busy pendant la requête ; erreur -> toast (quota de PDF atteint, sinon message générique).
// Le préfixe du nom de fichier suit la langue active, résolu à l'appel.

// Slugifie le titre pour le filename (proposition-<slug>.pdf).
function slugify(title: string, fallback: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // retire les accents
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? fallback : slug;
}

export function useExportPdf(proposalId: string, title: string, flush: () => Promise<void>) {
  const [isExporting, setIsExporting] = useState(false);

  const exportPdf = async () => {
    setIsExporting(true);
    try {
      await flush(); // garantit l'état persisté côté serveur
      const blob = await api.getBlob(`/proposals/${proposalId}/pdf`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const prefix = i18n.t("proposal-editor:export.file_prefix");
      a.download = `${prefix}-${slugify(title, prefix)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(pdfExportErrorMessage(err));
    } finally {
      setIsExporting(false);
    }
  };

  return { exportPdf, isExporting };
}
