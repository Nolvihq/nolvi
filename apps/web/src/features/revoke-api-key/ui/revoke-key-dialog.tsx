import { Trans, useTranslation } from "react-i18next";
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
import { useRevokeApiKey } from "@/entities/api-key/api";
import type { ApiKeyDto } from "@/entities/api-key/model";

// RevokeKeyDialog — confirmation AlertDialog avant révocation d'une clé API (API-01).
// Action destructive : bouton "Révoquer" en rouge, référence le préfixe de la clé.

interface RevokeKeyDialogProps {
  apiKey: ApiKeyDto | null;
  onOpenChange: (open: boolean) => void;
}

export function RevokeKeyDialog({ apiKey, onOpenChange }: RevokeKeyDialogProps) {
  const { t } = useTranslation();
  const { mutate: revoke, isPending } = useRevokeApiKey(() => onOpenChange(false));

  function handleRevoke() {
    if (!apiKey) return;
    revoke(apiKey.id);
  }

  return (
    <AlertDialog open={apiKey !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("settings-api:dialogs.revoke_key.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            <Trans
              i18nKey="settings-api:dialogs.revoke_key.body"
              values={{ prefix: apiKey?.prefix ?? "" }}
              components={{ code: <code className="font-mono" /> }}
            />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>{t("settings-api:dialogs.revoke_key.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleRevoke}
            disabled={isPending}
            className="border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
          >
            {isPending ? t("settings-api:dialogs.revoke_key.pending") : t("settings-api:dialogs.revoke_key.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
