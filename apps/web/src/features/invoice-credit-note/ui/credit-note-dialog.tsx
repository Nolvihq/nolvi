import type { MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { useCreateCreditNote } from "@/entities/invoice/api";
import { mutationErrorMessage } from "@/entities/invoice/model";
import { creditNoteRefundWarning } from "../model";

// Confirmation destructive avant création d'un avoir total (D-05, B-06). Le serveur reste l'autorité
// (owner-only 403, un seul avoir par facture 409). Le dialog reste ouvert pendant l'envoi.

const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;

const OWNER_ONLY_TOAST = "Seul le propriétaire peut créer un avoir.";
const EXISTS_TOAST = "Un avoir existe déjà pour cette facture.";
const GENERIC_ERROR_TOAST = "Impossible de créer l'avoir. Réessayez.";
const RELEASE_TIME_NOTICE = "Les saisies de temps de cette facture redeviendront facturables.";
const RELEASE_BUDGET_NOTICE = "Le budget du projet pourra être facturé de nouveau.";

interface CreditNoteDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "invoiceNumber" | "status" | "lines">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreditNoteDialog({ invoice, open, onOpenChange }: CreditNoteDialogProps) {
  const navigate = useNavigate();
  const { mutate, isPending } = useCreateCreditNote();
  const label = invoice.invoiceNumber ?? "cette facture";
  const refundWarning = creditNoteRefundWarning(invoice.status);
  const hasTimeLines = invoice.lines.some((line) => line.sourceType === "TIME");
  const hasBudgetLines = invoice.lines.some((line) => line.sourceType === "BUDGET");

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    onOpenChange(next);
  };

  const handleCreate = (event: MouseEvent<HTMLButtonElement>) => {
    // Radix ferme l'AlertDialog au clic sur Action : on garde la main jusqu'à la réponse.
    event.preventDefault();
    if (isPending) return;
    mutate(invoice.id, {
      onSuccess: (creditNote) => {
        toast.success(
          creditNote.invoiceNumber ? `Avoir ${creditNote.invoiceNumber} créé.` : "Avoir créé.",
          { action: { label: "Voir l'avoir", onClick: () => navigate(`/invoices/${creditNote.id}`) } },
        );
        onOpenChange(false);
      },
      onError: (error) => {
        toast.error(
          mutationErrorMessage(
            error,
            { [HTTP_FORBIDDEN]: OWNER_ONLY_TOAST, [HTTP_CONFLICT]: EXISTS_TOAST },
            GENERIC_ERROR_TOAST,
          ),
        );
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Créer un avoir pour {label} ?</AlertDialogTitle>
          <AlertDialogDescription>
            L'avoir annule intégralement la facture : mêmes lignes, montants négatifs. Il reçoit son propre
            numéro (AV-…) et ne peut pas être modifié. Les avoirs partiels ne sont pas disponibles.
          </AlertDialogDescription>
          {hasTimeLines && <p className="text-xs text-slate-500">{RELEASE_TIME_NOTICE}</p>}
          {hasBudgetLines && <p className="text-xs text-slate-500">{RELEASE_BUDGET_NOTICE}</p>}
        </AlertDialogHeader>
        {refundWarning && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p className="flex-1">{refundWarning}</p>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              Ne pas créer l'avoir
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleCreate}>
            <Button
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={isPending}
              aria-busy={isPending}
            >
              {isPending ? "Création…" : "Créer l'avoir"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
