import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Circle, CheckCircle2 } from "lucide-react";
import type { FirstRunChecklistDto, InstanceStatusDto } from "@kessel/shared";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Separator } from "@/shared/ui/separator";
import { Skeleton } from "@/shared/ui/skeleton";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { useFirstRunChecklist } from "@/entities/checklist/api";
import { checklistHiddenKey, checklistView, instanceLines, type ChecklistStepView } from "@/entities/checklist/model";
import { legalItemLabel } from "@/entities/invoice/status";

// Carte « Premiers pas » (UI-SPEC Surface 5, ONB-06, D-14, D-15). Rendue par ContactsPage, sous le h1.
// L'état de chaque étape vient de l'API : aucune case, aucun bouton ne marque une étape comme faite.
// Information d'aide : rien en cas d'erreur de chargement. Le masquage est local au navigateur (U-07).

const CARD_CLASS = "mb-6 rounded-lg border border-slate-200 bg-white p-4";
const LINK_CLASS = "text-xs text-slate-900 underline underline-offset-2 hover:no-underline";
// Cible tactile de 44 px pour les liens d'action des étapes (hors ligne masquée, qui reste un lien de texte).
const ACTION_LINK_CLASS = cn(LINK_CLASS, "inline-flex min-h-11 items-center");

function readHidden(orgId: string): boolean {
  try {
    return window.localStorage.getItem(checklistHiddenKey(orgId)) === "1";
  } catch {
    return false; // stockage indisponible (navigation privée) : la carte reste visible
  }
}

function writeHidden(orgId: string, hidden: boolean): void {
  try {
    if (hidden) window.localStorage.setItem(checklistHiddenKey(orgId), "1");
    else window.localStorage.removeItem(checklistHiddenKey(orgId));
  } catch {
    // le choix reste valable pour la session en cours via l'état local
  }
}

interface StepRowProps {
  step: ChecklistStepView;
  isOwner: boolean;
  isViewer: boolean;
}

function StepStatusIcon({ done }: { done: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {done ? (
        <CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />
      ) : (
        <Circle className="mt-1 h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />
      )}
      <span className="sr-only">{done ? t("onboarding:checklist.step_done") : t("onboarding:checklist.step_todo")}</span>
    </>
  );
}

function LegalIdentityDetails({ step, isOwner }: { step: ChecklistStepView; isOwner: boolean }) {
  const { t } = useTranslation();
  const labels = step.missing.map((item) => legalItemLabel(item)).join(", ");
  return (
    <>
      {labels && <p className="text-xs text-slate-500">{t("onboarding:checklist.missing", { labels })}</p>}
      {isOwner ? (
        <Link to="/settings/legal" className={ACTION_LINK_CLASS}>
          {t("onboarding:checklist.complete_cta")}
        </Link>
      ) : (
        <p className="text-xs text-slate-500">{t("onboarding:checklist.owner_hint")}</p>
      )}
    </>
  );
}

function StepRow({ step, isOwner, isViewer }: StepRowProps) {
  return (
    <li className="flex items-start gap-4 border-b border-slate-100 py-4 last:border-0">
      <StepStatusIcon done={step.done} />
      <div className="flex min-w-0 flex-col gap-1">
        <p className={cn("text-sm", step.done ? "text-slate-500" : "text-slate-900")}>{step.label}</p>
        {!step.done && step.key === "legalIdentity" && <LegalIdentityDetails step={step} isOwner={isOwner} />}
        {!step.done && step.description && <p className="text-xs text-slate-500">{step.description}</p>}
        {!step.done && step.action && !isViewer && (
          <Link to={step.action.href} className={ACTION_LINK_CLASS}>
            {step.action.label}
          </Link>
        )}
      </div>
    </li>
  );
}

function InstanceBlock({ instance }: { instance: InstanceStatusDto }) {
  const { t } = useTranslation();
  return (
    <div>
      <Separator className="my-4" />
      <h3 className="text-sm font-semibold text-slate-900">{t("onboarding:checklist.instance.title")}</h3>
      <p className="text-xs text-slate-500">{t("onboarding:checklist.instance.help")}</p>
      <ul role="list" className="mt-2 flex flex-col gap-2">
        {instanceLines(instance).map((line) => (
          <li key={line.key} className="flex items-start gap-2">
            {line.ok ? (
              <CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-1 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            )}
            <p className="min-w-0 text-sm text-slate-900">{line.text}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChecklistCard({ dto }: { dto: FirstRunChecklistDto }) {
  const { t } = useTranslation();
  const { isOwner, isViewer } = useActiveRole();
  const [hidden, setHidden] = useState(() => readHidden(dto.orgId));
  const view = checklistView(dto, hidden);

  const changeHidden = (next: boolean) => {
    writeHidden(dto.orgId, next);
    setHidden(next);
  };

  if (view.kind === "none") return null;

  if (view.kind === "hidden-line") {
    return (
      <div className="mb-6 flex items-center gap-2 text-xs text-slate-500">
        <span>{t("onboarding:checklist.hidden_line")}</span>
        <button type="button" className={cn(LINK_CLASS, "inline-flex min-h-6 items-center")} onClick={() => changeHidden(false)}>
          {t("onboarding:checklist.show")}
        </button>
      </div>
    );
  }

  return (
    <section className={CARD_CLASS} aria-labelledby="first-run-checklist-title">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline gap-2">
            <h2 id="first-run-checklist-title" className="text-base font-semibold text-slate-900">
              {t("onboarding:checklist.title")}
            </h2>
            <span className="text-xs text-slate-500">{t("onboarding:checklist.progress", { done: view.doneCount, total: dto.total })}</span>
          </div>
          <p className="text-xs text-slate-500">{t("onboarding:checklist.subtitle")}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("onboarding:checklist.hide_aria")}
          onClick={() => changeHidden(true)}
        >
          {t("onboarding:checklist.hide")}
        </Button>
      </div>
      <ol role="list" className="mt-4">
        {view.steps.map((step) => (
          <StepRow key={step.key} step={step} isOwner={isOwner} isViewer={isViewer} />
        ))}
      </ol>
      {view.instance && <InstanceBlock instance={view.instance} />}
    </section>
  );
}

export function FirstRunChecklist() {
  const { data, isPending, isError } = useFirstRunChecklist();
  if (isError) return null;
  if (isPending) return <Skeleton className="mb-6 h-32 w-full" />;
  return <ChecklistCard dto={data} />;
}
