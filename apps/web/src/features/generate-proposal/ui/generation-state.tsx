import { AlertCircle, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Button } from "@/shared/ui/button";
import { useGenerationSteps } from "../lib/use-generation-steps";

// États asynchrones de la génération, rendus DANS le même Dialog max-w-xl que le brief (04-UI-SPEC
// interdit de fermer pendant la génération). Quatre sous-états :
//   - loading : titre "Génération en cours…", Loader2, étape FR courante (scheduler), sous-ligne
//     calibration si historique, barre indéterminée, bouton Annuler (abort -> brief préservé).
//   - failed (échec LLM/réseau/IDOR) : AlertCircle rouge, "La génération a échoué", Réessayer + Annuler.
//   - malformed (502 MODEL_OUTPUT_MALFORMED, D-16) : même structure que failed, phrase D-16, précision
//     « pas décompté de votre quota », Annuler / Rédiger manuellement / Réessayer (relance complète).
//   - ai-disabled (503 IA non configurée) : AlertCircle slate, "Génération IA
//     indisponible", Rédiger manuellement (pas de retry : inutile sans fournisseur).
// Aucun toast ici (canal = bloc inline) ; aucun détail serveur leaké (T-4-web-leak).

interface GenerationStateProps {
  phase: "loading" | "failed" | "malformed" | "ai-disabled";
  hasWonHistory: boolean;
  onCancel: () => void;
  onRetry: () => void;
  onWriteManually: () => void;
}

export function GenerationState({
  phase,
  hasWonHistory,
  onCancel,
  onRetry,
  onWriteManually,
}: GenerationStateProps) {
  if (phase === "loading") {
    return <LoadingState hasWonHistory={hasWonHistory} onCancel={onCancel} />;
  }
  if (phase === "ai-disabled") {
    return <AiDisabledState onWriteManually={onWriteManually} />;
  }
  if (phase === "malformed") {
    return <MalformedState onRetry={onRetry} onCancel={onCancel} onWriteManually={onWriteManually} />;
  }
  return <FailedState onRetry={onRetry} onCancel={onCancel} />;
}

function LoadingState({
  hasWonHistory,
  onCancel,
}: {
  hasWonHistory: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { step } = useGenerationSteps(true);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("proposals:generation.loading_title")}</DialogTitle>
      </DialogHeader>
      <div className="flex flex-col items-center gap-4 py-12 text-center">
        <Loader2 className="h-6 w-6 animate-spin text-slate-500" />
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold text-slate-900">{step}</p>
          {hasWonHistory && (
            <p className="text-sm text-slate-500">{t("proposals:generation.calibrated")}</p>
          )}
        </div>
        {/* Barre indéterminée : réassurance décorative, PAS un pourcentage réel (04-UI-SPEC). */}
        <div className="h-1 w-48 overflow-hidden rounded-full bg-slate-100">
          <div className="h-full w-1/3 animate-pulse rounded-full bg-slate-300" />
        </div>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("proposals:generation.cancel")}
        </Button>
      </div>
    </>
  );
}

function FailedState({ onRetry, onCancel }: { onRetry: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("proposals:generation.failed.title")}</DialogTitle>
      </DialogHeader>
      <div className="flex flex-col items-center gap-4 py-12 text-center">
        <AlertCircle className="h-6 w-6 text-red-600" />
        <p className="max-w-sm text-sm text-red-600">{t("proposals:generation.failed.body")}</p>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>
            {t("proposals:generation.cancel")}
          </Button>
          <Button type="button" onClick={onRetry}>
            {t("proposals:generation.retry")}
          </Button>
        </div>
      </div>
    </>
  );
}

function MalformedState({
  onRetry,
  onCancel,
  onWriteManually,
}: {
  onRetry: () => void;
  onCancel: () => void;
  onWriteManually: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("proposals:generation.failed.title")}</DialogTitle>
      </DialogHeader>
      <div className="flex flex-col items-center gap-4 py-12 text-center">
        <AlertCircle className="h-6 w-6 text-red-600" />
        <div className="flex max-w-sm flex-col gap-1">
          <p className="text-sm text-red-600">{t("proposals:generation.malformed.body")}</p>
          <p className="text-xs text-slate-500">{t("proposals:generation.malformed.quota_note")}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>
            {t("proposals:generation.cancel")}
          </Button>
          <Button type="button" variant="outline" onClick={onWriteManually}>
            {t("proposals:generation.write_manually")}
          </Button>
          <Button type="button" onClick={onRetry}>
            {t("proposals:generation.retry")}
          </Button>
        </div>
      </div>
    </>
  );
}

function AiDisabledState({ onWriteManually }: { onWriteManually: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("proposals:generation.ai_disabled.title")}</DialogTitle>
      </DialogHeader>
      <div className="flex flex-col items-center gap-4 py-12 text-center">
        <AlertCircle className="h-6 w-6 text-slate-400" />
        <p className="max-w-sm text-sm text-slate-600">{t("proposals:generation.ai_disabled.body")}</p>
        <Button type="button" variant="outline" onClick={onWriteManually}>
          {t("proposals:generation.write_manually")}
        </Button>
      </div>
    </>
  );
}
