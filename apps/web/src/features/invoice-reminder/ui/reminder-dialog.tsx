import type { MouseEvent } from "react";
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
import { useRecordReminder } from "@/entities/invoice/api";

// Relance en mode "record-only" (B-13) : aucune notification n'est envoyée, la copie le dit explicitement
// (T-6-50). Ouvert à tout membre non-viewer ; le serveur reste l'autorité.

const GENERIC_ERROR_TOAST = "Impossible d'enregistrer la relance. Réessayez.";

interface ReminderDialogProps {
  invoiceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ReminderDialog({ invoiceId, open, onOpenChange }: ReminderDialogProps) {
  const { mutate, isPending } = useRecordReminder();

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    onOpenChange(next);
  };

  const handleRecord = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (isPending) return;
    mutate(invoiceId, {
      onSuccess: (updated) => {
        toast.success(`Relance enregistrée (${updated.reminderCount}).`);
        onOpenChange(false);
      },
      onError: () => {
        toast.error(GENERIC_ERROR_TOAST);
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Enregistrer une relance ?</AlertDialogTitle>
          <AlertDialogDescription>
            Kessel n'envoie aucun e-mail. Cette action note seulement la date de relance dans l'historique de
            la facture. Contactez votre client vous-même.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              Ne pas enregistrer la relance
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleRecord}>
            <Button disabled={isPending} aria-busy={isPending}>
              {isPending ? "Enregistrement…" : "Enregistrer la relance"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
