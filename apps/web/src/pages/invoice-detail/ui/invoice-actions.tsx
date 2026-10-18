import { useState } from "react";
import { Download } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { downloadInvoiceFile } from "@/entities/invoice/api";
import type { InvoiceActionFlags } from "@/entities/invoice/model";

// Groupe d'actions du détail. Ce plan : téléchargements PDF / Factur-X (INVUI-02/03).
// Émission / suppression (plan 10) et avoir / lien / relance (plan 11) s'y ajoutent via `flags`.

const PDF_ERROR = "Impossible de télécharger le PDF. Réessayez.";
const FACTURX_ERROR = "Impossible de télécharger le Factur-X. Réessayez.";

type DownloadKind = "pdf" | "facturx";

interface InvoiceActionsProps {
  invoice: InvoiceDetailDto;
  flags: InvoiceActionFlags;
}

export function InvoiceActions({ invoice, flags }: InvoiceActionsProps) {
  const [pending, setPending] = useState<DownloadKind | null>(null);

  const download = async (kind: DownloadKind) => {
    setPending(kind);
    try {
      await downloadInvoiceFile(invoice.id, kind, invoice.invoiceNumber ?? invoice.id);
    } catch {
      toast.error(kind === "pdf" ? PDF_ERROR : FACTURX_ERROR);
    } finally {
      setPending(null);
    }
  };

  const showFacturx = flags.showDownloads && invoice.facturxStatus === "DONE";

  return (
    <div className="flex flex-wrap gap-2">
      {flags.showDownloads && (
        <Button variant="outline" disabled={pending !== null} aria-busy={pending === "pdf"} onClick={() => download("pdf")}>
          <Download className="h-4 w-4" />
          {pending === "pdf" ? "Téléchargement…" : "Télécharger le PDF"}
        </Button>
      )}
      {showFacturx && (
        <Button
          variant="outline"
          disabled={pending !== null}
          aria-busy={pending === "facturx"}
          onClick={() => download("facturx")}
        >
          <Download className="h-4 w-4" />
          {pending === "facturx" ? "Téléchargement…" : "Télécharger le Factur-X"}
        </Button>
      )}
    </div>
  );
}
