import { useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { downloadInvoiceFile, useRegenerateFacturx } from "@/entities/invoice/api";
import { FACTURX_STATUS_META } from "@/entities/invoice/status";

// Carte Factur-X (INVUI-03). Hors brouillon. La régénération est réservée à l'owner (D-07) :
// l'UI masque le bouton, le serveur (@OrgRoles owner) reste l'autorité.

const DOWNLOAD_ERROR = "Impossible de télécharger le Factur-X. Réessayez.";
const REGENERATE_OK = "Factur-X régénéré.";
const REGENERATE_ERROR = "Impossible de régénérer le Factur-X. Réessayez.";

function metaFor(status: string | null) {
  return status === "DONE" || status === "FAILED" ? FACTURX_STATUS_META[status] : FACTURX_STATUS_META.PENDING;
}

export function FacturxStatusCard({ invoice, isOwner }: { invoice: InvoiceDetailDto; isOwner: boolean }) {
  const [downloading, setDownloading] = useState(false);
  const regenerate = useRegenerateFacturx();

  if (invoice.status === "DRAFT") return null;

  const status = invoice.facturxStatus;
  const meta = metaFor(status);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadInvoiceFile(invoice.id, "facturx", invoice.invoiceNumber ?? invoice.id);
    } catch {
      toast.error(DOWNLOAD_ERROR);
    } finally {
      setDownloading(false);
    }
  };

  const handleRegenerate = () => {
    regenerate.mutate(invoice.id, {
      onSuccess: () => toast.success(REGENERATE_OK),
      onError: () => toast.error(REGENERATE_ERROR),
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
          {downloading ? "Téléchargement…" : "Télécharger le Factur-X"}
        </Button>
      )}

      {status !== "DONE" && status !== "FAILED" && <p className="text-xs text-slate-500">Génération en cours.</p>}

      {status === "FAILED" && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-red-700">
          {invoice.facturxError && <p className="mb-1 font-mono text-xs">{invoice.facturxError}</p>}
          <p className="text-sm">La génération a échoué. L'émission de la facture n'est pas affectée.</p>
          {isOwner && (
            <Button
              variant="outline"
              className="mt-3"
              disabled={regenerate.isPending}
              aria-busy={regenerate.isPending}
              onClick={handleRegenerate}
            >
              <RefreshCw className="h-4 w-4" />
              Régénérer le Factur-X
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
