import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";

// Erreur de chargement plein écran des éditeurs de proposition et de template.
export function EditorError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-center">
      <p className="text-sm font-semibold text-red-600">{t("common:states.error.heading")}</p>
      <p className="text-sm text-slate-500">{t("common:states.error.body")}</p>
      <Button variant="outline" onClick={onRetry}>
        {t("common:states.error.retry")}
      </Button>
    </div>
  );
}
