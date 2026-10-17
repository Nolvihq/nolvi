import { useState } from "react";
import { formatDuration } from "@kessel/shared";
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
import { useSubmitWeek } from "@/entities/time-entry/api";

// « Soumettre la semaine » (D-13, A-07) : soumet uniquement les saisies DRAFT de l'utilisateur pour la semaine
// affichée ; les REJECTED ne sont pas soumises par ce bouton. Les toasts de succès et d'erreur viennent du hook.
// Le composant ne décide pas de sa visibilité : l'appelant le masque en lecture seule / viewer.

interface SubmitWeekButtonProps {
  from: string;
  to: string;
  draftCount: number;
  draftMinutes: number;
}

function confirmationBody(draftCount: number, draftMinutes: number): string {
  const duration = formatDuration(draftMinutes);
  if (draftCount === 1) {
    return `1 saisie, soit ${duration}, passera en « Soumis ». Elle ne sera plus modifiable sauf si le propriétaire la rejette.`;
  }
  return `${draftCount} saisies, soit ${duration}, passeront en « Soumis ». Elles ne seront plus modifiables sauf si le propriétaire les rejette.`;
}

export function SubmitWeekButton({ from, to, draftCount, draftMinutes }: SubmitWeekButtonProps) {
  const [open, setOpen] = useState(false);
  const submitWeek = useSubmitWeek();

  return (
    <>
      <Button
        disabled={draftCount === 0 || submitWeek.isPending}
        aria-busy={submitWeek.isPending}
        onClick={() => setOpen(true)}
      >
        Soumettre la semaine
      </Button>

      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Soumettre la semaine ?</AlertDialogTitle>
            <AlertDialogDescription>{confirmationBody(draftCount, draftMinutes)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" disabled={submitWeek.isPending}>
                Revenir à la grille
              </Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                disabled={submitWeek.isPending}
                aria-busy={submitWeek.isPending}
                onClick={(event) => {
                  event.preventDefault();
                  submitWeek.mutate({ from, to }, { onSuccess: () => setOpen(false) });
                }}
              >
                Soumettre la semaine
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
