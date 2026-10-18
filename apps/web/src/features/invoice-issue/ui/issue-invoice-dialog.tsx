import type { MouseEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import { CLIENT_ORGS_KEY } from "@/entities/client-org/api";
import { useIssueInvoice } from "@/entities/invoice/api";
import { mutationErrorMessage } from "@/entities/invoice/model";
import { ORG_SETTINGS_KEY } from "@/entities/legal/api";

// Confirmation d'irréversibilité avant émission (T-6-45). Le dialog reste ouvert pendant l'envoi et le
// bouton est désactivé : pas de double émission. Le serveur reste l'autorité (owner-only 403, garde
// d'identité légale 400) ; sur 400 on rafraîchit l'identité vendeur et les clients pour recalculer la checklist.

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;

const LEGAL_MISSING_TOAST = "Informations légales manquantes. Complétez-les puis réessayez.";
const OWNER_ONLY_TOAST = "Seul le propriétaire peut émettre une facture.";
const GENERIC_ERROR_TOAST = "Impossible d'émettre la facture. Réessayez.";

interface IssueInvoiceDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "clientName">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function IssueInvoiceDialog({ invoice, open, onOpenChange }: IssueInvoiceDialogProps) {
  const queryClient = useQueryClient();
  const { mutate, isPending } = useIssueInvoice();

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    onOpenChange(next);
  };

  const handleIssue = (event: MouseEvent<HTMLButtonElement>) => {
    // Radix ferme l'AlertDialog au clic sur Action : on garde la main jusqu'à la réponse.
    event.preventDefault();
    if (isPending) return;
    mutate(invoice.id, {
      onSuccess: (issued) => {
        toast.success(issued.invoiceNumber ? `Facture ${issued.invoiceNumber} émise.` : "Facture émise.");
        onOpenChange(false);
      },
      onError: (error) => {
        toast.error(
          mutationErrorMessage(
            error,
            { [HTTP_BAD_REQUEST]: LEGAL_MISSING_TOAST, [HTTP_FORBIDDEN]: OWNER_ONLY_TOAST },
            GENERIC_ERROR_TOAST,
          ),
        );
        queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
        queryClient.invalidateQueries({ queryKey: CLIENT_ORGS_KEY });
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Émettre cette facture ?</AlertDialogTitle>
          <AlertDialogDescription>
            Un numéro définitif sera attribué et la facture ne pourra plus être modifiée. La seule correction
            possible sera un avoir.
          </AlertDialogDescription>
          {invoice.clientName && <p className="text-xs text-slate-500">{invoice.clientName}</p>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              Ne pas émettre
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleIssue}>
            <Button disabled={isPending} aria-busy={isPending}>
              {isPending ? "Émission…" : "Émettre la facture"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
