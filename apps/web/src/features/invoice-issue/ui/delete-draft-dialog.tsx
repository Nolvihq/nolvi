import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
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

interface DeleteDraftDialogProps {
  invoiceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DeleteDraftDialog({ invoiceId, open, onOpenChange }: DeleteDraftDialogProps) {
  const { t } = useTranslation();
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
        toast.success(t("invoice-issue:delete_draft.toast.deleted"));
        onOpenChange(false);
        navigate("/invoices");
      },
      onError: (error) => {
        const notDraft = t("invoice-issue:delete_draft.toast.not_draft");
        toast.error(
          mutationErrorMessage(
            error,
            { [HTTP_FORBIDDEN]: notDraft, [HTTP_CONFLICT]: notDraft },
            t("invoice-issue:delete_draft.toast.generic_error"),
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
          <AlertDialogTitle>{t("invoice-issue:delete_draft.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("invoice-issue:delete_draft.description")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              {t("invoice-issue:delete_draft.cancel")}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleDelete}>
            <Button className="bg-red-600 text-white hover:bg-red-700" disabled={isPending} aria-busy={isPending}>
              {isPending ? t("invoice-issue:delete_draft.confirm_pending") : t("invoice-issue:delete_draft.confirm")}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
