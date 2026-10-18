import { useState } from "react";
import { Download, Send, Trash2 } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { DeleteDraftDialog } from "@/features/invoice-issue/ui/delete-draft-dialog";
import { IssueInvoiceDialog } from "@/features/invoice-issue/ui/issue-invoice-dialog";
import { downloadInvoiceFile } from "@/entities/invoice/api";
import type { InvoiceActionFlags } from "@/entities/invoice/model";
import { LEGAL_INCOMPLETE_TOOLTIP, OWNER_ONLY_TOOLTIP } from "@/entities/invoice/status";
import { LEGAL_CHECKLIST_ID } from "./legal-checklist";

// Groupe d'actions du détail : téléchargements PDF / Factur-X (INVUI-02/03), émission et suppression d'un
// brouillon (INVUI-02/04). Avoir / lien / relance (plan 11) s'y ajoutent via `flags`.

const PDF_ERROR = "Impossible de télécharger le PDF. Réessayez.";
const FACTURX_ERROR = "Impossible de télécharger le Factur-X. Réessayez.";

type DownloadKind = "pdf" | "facturx";

const ISSUE_REASON_ID = "issue-disabled-reason";

interface IssueButtonProps {
  flags: InvoiceActionFlags;
  onClick: () => void;
}

// Bouton d'émission gardé (D-05, B-04). Désactivé : la raison est portée par un Tooltip (span focusable
// autour du bouton) et par aria-describedby (carte checklist pour "legal", texte sr-only pour "role").
function IssueButton({ flags, onClick }: IssueButtonProps) {
  const button = (
    <Button disabled={!flags.issueEnabled} onClick={onClick}>
      <Send className="h-4 w-4" />
      Émettre la facture
    </Button>
  );
  if (flags.issueEnabled) return button;

  const isLegal = flags.issueDisabledReason === "legal";
  const reason = isLegal ? LEGAL_INCOMPLETE_TOOLTIP : OWNER_ONLY_TOOLTIP;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" tabIndex={0} aria-describedby={isLegal ? LEGAL_CHECKLIST_ID : ISSUE_REASON_ID}>
            {button}
          </span>
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      {!isLegal && (
        <span id={ISSUE_REASON_ID} className="sr-only">
          {reason}
        </span>
      )}
    </TooltipProvider>
  );
}

interface InvoiceActionsProps {
  invoice: InvoiceDetailDto;
  flags: InvoiceActionFlags;
}

export function InvoiceActions({ invoice, flags }: InvoiceActionsProps) {
  const [pending, setPending] = useState<DownloadKind | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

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
      {flags.showDelete && (
        <Button variant="ghost" className="text-red-600" onClick={() => setDeleteOpen(true)}>
          <Trash2 className="h-4 w-4" />
          Supprimer le brouillon
        </Button>
      )}
      {flags.showIssue && <IssueButton flags={flags} onClick={() => setIssueOpen(true)} />}

      {flags.showIssue && (
        <IssueInvoiceDialog invoice={invoice} open={issueOpen} onOpenChange={setIssueOpen} />
      )}
      {flags.showDelete && <DeleteDraftDialog invoiceId={invoice.id} open={deleteOpen} onOpenChange={setDeleteOpen} />}
    </div>
  );
}
