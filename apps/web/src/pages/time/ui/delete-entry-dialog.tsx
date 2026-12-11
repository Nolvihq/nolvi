import { formatDuration, type TimeEntryViewDto } from "@nolvi/shared";
import { useTranslation } from "react-i18next";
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
import { useDeleteTimeEntry } from "@/entities/time-entry/api";
import { formatDate } from "@/shared/lib/format";

const YMD_LENGTH = 10;

// Confirmation de suppression d'une saisie (liste et popover de cellule). `entry` null = fermé.
export function DeleteEntryDialog({ entry, onClose }: { entry: TimeEntryViewDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const deleteEntry = useDeleteTimeEntry();

  return (
    <AlertDialog
      open={entry !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("time:popover.delete_title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {entry
              ? t("time:popover.delete_description", {
                  duration: formatDuration(entry.durationMinutes),
                  project: entry.projectTitle,
                  date: formatDate(entry.date.slice(0, YMD_LENGTH)),
                })
              : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={deleteEntry.isPending}>
              {t("time:popover.keep")}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              className="bg-red-600 text-white hover:bg-red-600/90"
              disabled={deleteEntry.isPending}
              onClick={(event) => {
                event.preventDefault();
                if (!entry) return;
                deleteEntry.mutate(entry.id, { onSuccess: onClose });
              }}
            >
              {t("time:popover.delete_confirm")}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
