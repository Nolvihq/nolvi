import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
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
import { useUpdateProjectStatus } from "@/entities/project/api";
import { PROJECT_STATUS_META } from "@/entities/project/status";
import type { Project } from "@/entities/project/model";

// ProjectStatusControl — couche `features/update-project-status` (FSD).
//
// Si ACTIVE  → DropdownMenu (trigger bouton) avec 2 items de transition :
//   - "Marquer comme terminé" → ouvre AlertDialog de confirmation COMPLETED
//   - "Annuler le projet"     → ouvre AlertDialog de confirmation CANCELLED (destructive)
//   Chaque item ouvre son propre AlertDialog avant d'envoyer le PATCH.
//
// Si COMPLETED ou CANCELLED → Badge statut seul (read-only, pas de contrôle).
//
// Le statut est irréversible (CONTEXT.md) : pas d'optimistic update (refetch serveur après succès).
// Copy exacte 02-UI-SPEC §Copywriting.

type PendingStatus = "COMPLETED" | "CANCELLED" | null;

interface ProjectStatusControlProps {
  project: Project;
}

export function ProjectStatusControl({ project }: ProjectStatusControlProps) {
  const { t } = useTranslation();
  const [pendingStatus, setPendingStatus] = useState<PendingStatus>(null);
  const { mutate: updateStatus, isPending } = useUpdateProjectStatus(project.id);
  const meta = PROJECT_STATUS_META[project.status];

  if (project.status !== "ACTIVE") {
    return <Badge className={meta.badge}>{meta.label}</Badge>;
  }

  const handleConfirm = () => {
    if (pendingStatus) {
      updateStatus({ status: pendingStatus }, { onSettled: () => setPendingStatus(null) });
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            <Badge className={meta.badge}>{meta.label}</Badge>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setPendingStatus("COMPLETED")}>
            {t("projects:status_control.mark_completed")}
          </DropdownMenuItem>
          <DropdownMenuItem destructive onSelect={() => setPendingStatus("CANCELLED")}>
            {t("projects:status_control.cancel_project")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Dialog COMPLETED */}
      <AlertDialog
        open={pendingStatus === "COMPLETED"}
        onOpenChange={(open) => { if (!open) setPendingStatus(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("projects:status_control.complete_title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("projects:status_control.complete_body")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" size="sm">{t("projects:status_control.back")}</Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button size="sm" disabled={isPending} onClick={handleConfirm}>
                {t("projects:status_control.complete_confirm")}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dialog CANCELLED */}
      <AlertDialog
        open={pendingStatus === "CANCELLED"}
        onOpenChange={(open) => { if (!open) setPendingStatus(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("projects:status_control.cancel_title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("projects:status_control.cancel_body")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" size="sm">{t("projects:status_control.back")}</Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                size="sm"
                disabled={isPending}
                className="text-red-600 hover:text-red-600"
                variant="outline"
                onClick={handleConfirm}
              >
                {t("projects:status_control.cancel_project")}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
