import { useTranslation } from "react-i18next";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import type { AutosaveState } from "../lib/debounced-saver";

// Indicateur d'autosave (03-UI-SPEC §Autosave Indicator). 3 états dans le header de l'éditeur :
// Enregistré (Check vert) / Enregistrement… (Loader2 spin) / Échec, nouvel essai… (AlertCircle rouge).
// Ne bloque jamais l'édition.

interface AutosaveIndicatorProps {
  state: AutosaveState;
}

export function AutosaveIndicator({ state }: AutosaveIndicatorProps) {
  const { t } = useTranslation();
  if (state === "saving") {
    return (
      <span className="flex items-center gap-1 text-sm text-slate-500">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t("proposal-editor:autosave.saving")}
      </span>
    );
  }
  if (state === "error") {
    return (
      <span className="flex items-center gap-1 text-sm text-red-600">
        <AlertCircle className="h-3.5 w-3.5" />
        {t("proposal-editor:autosave.error")}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-sm text-slate-500">
      <Check className="h-3.5 w-3.5 text-green-600" />
      {t("proposal-editor:autosave.saved")}
    </span>
  );
}
