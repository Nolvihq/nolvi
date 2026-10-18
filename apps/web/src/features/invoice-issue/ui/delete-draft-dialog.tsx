import type { MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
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
import { useDeleteInvoice } from "@/entities/invoice/api";
import { mutationErrorMessage } from "@/entities/invoice/model";

// Suppression d'un brouillon (D-06). Le serveur refuse si la facture n'est plus un brouillon (403/409).

const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;

const NOT_DRAFT_TOAST = "Cette facture n'est plus un brouillon et ne peut pas être supprimée.";
const GENERIC_ERROR_TOAST = "Impossible de supprimer le brouillon. Réessayez.";

interface DeleteDraftDialogProps {
  invoiceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DeleteDraftDialog({ invoiceId, open, onOpenChange }: DeleteDraftDialogProps) {
  const navigate = useNavigate();
  const { mutate, isPending } = useDeleteInvoice();

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    onOpenChange(next);
  };

  const handleDelete = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (isPending) return;
    mutate(invoiceId, {
      onSuccess: () => {
        toast.success("Brouillon supprimé.");
        onOpenChange(false);
        navigate("/invoices");
      },
      onError: (error) => {
        toast.error(
          mutationErrorMessage(
            error,
            { [HTTP_FORBIDDEN]: NOT_DRAFT_TOAST, [HTTP_CONFLICT]: NOT_DRAFT_TOAST },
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
          <AlertDialogTitle>Supprimer ce brouillon ?</AlertDialogTitle>
          <AlertDialogDescription>
            Le brouillon sera supprimé définitivement. Les saisies de temps qu'il contenait redeviennent
            facturables.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              Garder le brouillon
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleDelete}>
            <Button className="bg-red-600 text-white hover:bg-red-700" disabled={isPending} aria-busy={isPending}>
              {isPending ? "Suppression…" : "Supprimer le brouillon"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
