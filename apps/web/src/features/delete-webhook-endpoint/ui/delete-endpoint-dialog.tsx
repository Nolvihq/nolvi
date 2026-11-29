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
import { useDeleteEndpoint } from "@/entities/webhook-endpoint/api";
import type { WebhookEndpointDto } from "@/entities/webhook-endpoint/model";

// DeleteEndpointDialog — confirmation AlertDialog avant suppression d'un webhook endpoint.
// Action destructive irréversible — les livraisons en cours sont abandonnées.

interface DeleteEndpointDialogProps {
  endpoint: WebhookEndpointDto | null;
  onOpenChange: (open: boolean) => void;
}

export function DeleteEndpointDialog({ endpoint, onOpenChange }: DeleteEndpointDialogProps) {
  const { t } = useTranslation();
  const { mutate: deleteEndpoint, isPending } = useDeleteEndpoint(() => onOpenChange(false));

  function handleDelete() {
    if (!endpoint) return;
    deleteEndpoint(endpoint.id);
  }

  return (
    <AlertDialog open={endpoint !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("settings-api:dialogs.delete_endpoint.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("settings-api:dialogs.delete_endpoint.body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>{t("settings-api:dialogs.delete_endpoint.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleDelete}
            disabled={isPending}
            className="border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
          >
            {isPending ? t("settings-api:dialogs.delete_endpoint.pending") : t("settings-api:dialogs.delete_endpoint.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
