import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, RefreshCw } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { downloadInvoiceFile, useRegenerateFacturx } from "@/entities/invoice/api";
import { FACTURX_STATUS_META } from "@/entities/invoice/status";
import { facturxErrorMessage } from "../lib/facturx-error";

// Carte Factur-X (INVUI-03). Hors brouillon. La régénération est réservée à l'owner (D-07) :
// l'UI masque le bouton, le serveur (@OrgRoles owner) reste l'autorité.

function metaFor(status: string | null) {
  return status === "DONE" || status === "FAILED" ? FACTURX_STATUS_META[status] : FACTURX_STATUS_META.PENDING;
}

export function FacturxStatusCard({ invoice, isOwner }: { invoice: InvoiceDetailDto; isOwner: boolean }) {
  const { t } = useTranslation();
  const [downloading, setDownloading] = useState(false);
  const regenerate = useRegenerateFacturx();

  if (invoice.status === "DRAFT") return null;

  const status = invoice.facturxStatus;
  const meta = metaFor(status);
  // Le diagnostic persisté est un texte français de l'API : seule sa clé de catalogue est affichée.
  const failure = invoice.facturxError ? facturxErrorMessage(invoice.facturxError) : null;

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadInvoiceFile(invoice.id, "facturx", invoice.invoiceNumber ?? invoice.id);
    } catch {
      toast.error(t("invoice-detail:actions.facturx_error"));
    } finally {
      setDownloading(false);
    }
  };

  const handleRegenerate = () => {
    regenerate.mutate(invoice.id, {
      onSuccess: () => toast.success(t("invoice-detail:facturx.regenerated")),
      onError: () => toast.error(t("invoice-detail:facturx.regenerate_error")),
    });
  };

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-base font-semibold text-slate-900">Factur-X</h2>
        <Badge className={meta.badge}>{meta.label}</Badge>
      </div>

      {status === "DONE" && (
        <Button variant="outline" disabled={downloading} aria-busy={downloading} onClick={handleDownload}>
          <Download className="h-4 w-4" />
          {downloading ? t("invoice-detail:actions.download_pending") : t("invoice-detail:actions.download_facturx")}
        </Button>
      )}

      {status !== "DONE" && status !== "FAILED" && <p className="text-xs text-slate-500">{t("invoice-detail:facturx.generating")}</p>}

      {status === "FAILED" && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-red-700">
          {failure && <p className="mb-1 font-mono text-xs">{t(failure.key, failure.values)}</p>}
          <p className="text-sm">{t("invoice-detail:facturx.failed")}</p>
          {isOwner && (
            <Button
              variant="outline"
              className="mt-3"
              disabled={regenerate.isPending}
              aria-busy={regenerate.isPending}
              onClick={handleRegenerate}
            >
              <RefreshCw className="h-4 w-4" />
              {t("invoice-detail:facturx.regenerate")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
