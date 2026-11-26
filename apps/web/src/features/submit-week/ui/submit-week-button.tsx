import { useState } from "react";
import { useTranslation } from "react-i18next";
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

export function SubmitWeekButton({ from, to, draftCount, draftMinutes }: SubmitWeekButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const submitWeek = useSubmitWeek();

  return (
    <>
      <Button
        disabled={draftCount === 0 || submitWeek.isPending}
        aria-busy={submitWeek.isPending}
        onClick={() => setOpen(true)}
      >
        {t("time-entry:submit_week.button")}
      </Button>

      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("time-entry:submit_week.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("time-entry:submit_week.confirm", { count: draftCount, duration: formatDuration(draftMinutes) })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" disabled={submitWeek.isPending}>
                {t("time-entry:submit_week.back")}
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
                {t("time-entry:submit_week.button")}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
