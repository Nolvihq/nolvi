import { useState } from "react";
import type { DateWindow } from "@kessel/shared";
import { ApiError, api } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { toast } from "@/shared/ui/sonner";

// useCsvDownload — export CSV de la période (PROFIT-04, D-15..D-18). Blob -> <a download> temporaire,
// nettoyage (revoke + isPending) dans `finally`. Le nom de fichier est construit côté client depuis une
// fenêtre déjà validée (YYYY-MM-DD) ; le Content-Disposition serveur reste l'autorité (T-04-39).

export type CsvKind = "invoices" | "time-entries";

// Nom lu à l'appel dans la langue active ; la fenêtre est déjà validée (YYYY-MM-DD).
function buildFilename(kind: CsvKind, window: DateWindow): string {
  const { from, to } = window;
  return kind === "invoices"
    ? i18n.t("profitability:exports.filename_invoices", { from, to })
    : i18n.t("profitability:exports.filename_time", { from, to });
}

const FORBIDDEN_STATUS = 403;
const CSV_LINE_SEPARATOR = "\r\n";
const HEADER_ONLY_LINE_COUNT = 1;

export function useCsvDownload(kind: CsvKind) {
  const [isPending, setIsPending] = useState(false);
  const [forbidden, setForbidden] = useState(false);

  const download = async (window: DateWindow): Promise<void> => {
    const { from, to } = window;
    const filename = buildFilename(kind, window);
    setIsPending(true);
    let url: string | null = null;
    try {
      const blob = await api.getBlob(`/profitability/exports/${kind}.csv?from=${from}&to=${to}`);
      url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      const lineCount = (await blob.text()).trim().split(CSV_LINE_SEPARATOR).length;
      if (lineCount <= HEADER_ONLY_LINE_COUNT) {
        toast.info(i18n.t("profitability:exports.header_only"));
      } else {
        toast.success(i18n.t("profitability:exports.downloaded", { filename }));
      }
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === FORBIDDEN_STATUS) {
        setForbidden(true);
      } else {
        toast.error(i18n.t("profitability:exports.error"));
      }
    } finally {
      if (url !== null) URL.revokeObjectURL(url);
      setIsPending(false);
    }
  };

  return { download, isPending, forbidden };
}
