import { AlertTriangle, Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { OrgAiSettingsDto } from "@kessel/shared";
import { toast } from "@/shared/ui/sonner";
import { Badge } from "@/shared/ui/badge";
import { Label } from "@/shared/ui/label";
import { Switch } from "@/shared/ui/switch";
import { PageError, SkeletonForm } from "@/shared/ui/page-states";
import { cn } from "@/shared/lib/utils";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useOrgAi, useUpdateOrgAi } from "@/entities/org-ai/api";
import {
  formatResetDate,
  modelStatusBadge,
  quotaLineView,
  shouldShowUntestedNotice,
  type QuotaLine,
} from "@/entities/org-ai/model";

// SettingsAiPage — page /settings/ai (04-UI-SPEC Surface 6, ONB-07, ONB-03, D-11, D-25 à D-27).
// Lisible par tous les rôles ; seul l'owner bascule le Switch (le serveur refuse les autres en 403).
// Le web lit `usage` et `resetAt` de l'API : il ne calcule jamais un quota.

const SWITCH_ID = "org-ai-enabled";

function DefinitionRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-4">
      <dt className="w-28 shrink-0 text-sm text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

export function GenerationCard({ settings, isOwner }: { settings: OrgAiSettingsDto; isOwner: boolean }) {
  const { t } = useTranslation();
  const { mutate: update, isPending } = useUpdateOrgAi();
  const canToggle = isOwner && settings.configured;
  const badge = modelStatusBadge(settings.modelStatus);

  function handleChange(checked: boolean) {
    update(checked, {
      onSuccess: () =>
        toast.success(checked ? t("settings-ai:generation.enabled_toast") : t("settings-ai:generation.disabled_toast")),
      onError: () => toast.error(t("settings-ai:generation.update_error")),
    });
  }

  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">{t("settings-ai:generation.title")}</h2>

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <Switch
            id={SWITCH_ID}
            checked={settings.enabled}
            onCheckedChange={handleChange}
            disabled={!canToggle || isPending}
            aria-describedby={`${SWITCH_ID}-help`}
          />
          <Label htmlFor={SWITCH_ID}>{t("settings-ai:generation.switch_label")}</Label>
        </div>
        <p id={`${SWITCH_ID}-help`} className="text-xs text-slate-500">
          {isOwner ? t("settings-ai:generation.switch_help_owner") : t("settings-ai:generation.switch_help_member")}
        </p>
      </div>

      {!settings.configured && (
        <p role="status" className="flex items-start gap-2 text-xs text-amber-700">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {isOwner ? t("settings-ai:generation.not_configured_owner") : t("settings-ai:generation.not_configured_member")}
          </span>
        </p>
      )}

      <dl className="flex flex-col gap-2">
        <DefinitionRow label={t("settings-ai:generation.provider")}>
          {settings.provider ?? t("settings-ai:generation.not_provided")}
        </DefinitionRow>
        <DefinitionRow label={t("settings-ai:generation.model")}>
          <div className="flex flex-wrap items-center gap-2">
            {settings.model === null ? (
              t("settings-ai:generation.not_provided")
            ) : (
              <span className="min-w-0 break-words font-mono text-xs">{settings.model}</span>
            )}
            {settings.configured && badge && <Badge className={badge.className}>{badge.label}</Badge>}
          </div>
        </DefinitionRow>
        <DefinitionRow label={t("settings-ai:generation.processing")}>
          {settings.region ?? t("settings-ai:generation.not_provided")}
        </DefinitionRow>
      </dl>

      {shouldShowUntestedNotice(settings) && (
        <p role="status" className="flex items-start gap-2 text-xs text-slate-600">
          <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("settings-ai:generation.untested_notice")}</span>
        </p>
      )}

      <a
        href="/legal/confidentialite#sous-traitants"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-6 items-center self-start text-sm text-slate-900 underline underline-offset-2"
      >
        {t("settings-ai:generation.subprocessors_link")}
      </a>
    </section>
  );
}

interface QuotaRowProps {
  label: string;
  line: QuotaLine;
  /** Faux quand l'usage compté est sans objet (IA non configurée) : pas de « Quota atteint. ». */
  isReachedShown: boolean;
}

function QuotaRow({ label, line, isReachedShown }: QuotaRowProps) {
  const { t } = useTranslation();
  const view = quotaLineView(line);

  if (view.kind === "unlimited") {
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span className="text-slate-600">{label}</span>
          <span className="font-semibold tabular-nums text-slate-900">{t("settings-ai:usage.unlimited", { used: view.used })}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-slate-600">{label}</span>
        <span className="font-semibold tabular-nums text-slate-900">
          {view.used} / {view.max}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuenow={Math.min(view.used, view.max)}
        aria-valuemax={view.max}
        className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
      >
        <div
          className={cn("h-full rounded-full", view.reached && isReachedShown ? "bg-amber-700" : "bg-slate-900")}
          style={{ width: `${view.percent}%` }}
        />
      </div>
      {view.reached && isReachedShown && (
        <p className="flex items-center gap-1 text-xs text-amber-700">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("settings-ai:usage.reached")}</span>
        </p>
      )}
    </div>
  );
}

// IA non configurée : la génération est indisponible de toute façon (notice de la carte IA), le quota IA
// atteint n'est donc pas signalé. Le quota PDF ne dépend pas de l'IA et reste signalé.
export function UsageCard({ settings }: { settings: OrgAiSettingsDto }) {
  const { t } = useTranslation();
  const { usage } = settings;
  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">{t("settings-ai:usage.title")}</h2>
      <QuotaRow label={t("settings-ai:usage.ai_label")} line={usage.ai} isReachedShown={settings.configured} />
      <QuotaRow label={t("settings-ai:usage.pdf_label")} line={usage.pdf} isReachedShown />
      <p className="text-xs text-slate-500">{t("settings-ai:usage.reset_note", { date: formatResetDate(usage.resetAt) })}</p>
      <p className="text-xs text-slate-500">{t("settings-ai:usage.quota_note")}</p>
    </section>
  );
}

export function SettingsAiPage() {
  const { t } = useTranslation();
  const { isOwner } = useIsOwner();
  const { data, isPending, isError, refetch } = useOrgAi();

  function renderBody() {
    if (isPending) return <SkeletonForm fields={3} />;
    if (isError) {
      return <PageError onRetry={() => void refetch()} heading={t("settings-ai:page.load_error")} />;
    }
    return (
      <div className="flex flex-col gap-6">
        <GenerationCard settings={data} isOwner={isOwner} />
        <UsageCard settings={data} />
      </div>
    );
  }

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("settings-ai:page.title")}</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">
          {t("settings-ai:page.intro")}
        </p>
      </header>
      {renderBody()}
    </div>
  );
}
