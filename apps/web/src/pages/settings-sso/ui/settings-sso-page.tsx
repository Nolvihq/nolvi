import { KeyRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SsoProviderDto } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { ForbiddenCard, PageError, SkeletonForm } from "@/shared/ui/page-states";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useSsoSettings } from "@/entities/sso/api";
import { SsoDetailCard } from "./sso-detail-card";

// SettingsSsoPage : page /settings/sso (SSO-01). Réservée à l'owner : la requête du fournisseur n'est envoyée que
// pour lui (useIsOwner est fail closed), le serveur répond 403 aux autres de toute façon.
// Un seul fournisseur par org (D8) : la page ne liste jamais de fournisseurs.

// État affiché, un seul à la fois. `SsoSettingsView` ne connaît ni le réseau ni le rôle : la page décide.
export type SsoViewState =
  | { kind: "loading" }
  | { kind: "forbidden" }
  | { kind: "error"; onRetry: () => void }
  | { kind: "empty"; onConfigure: () => void }
  | { kind: "read"; provider: SsoProviderDto; onEdit?: () => void; onDelete?: () => void };

function EmptyCard({ onConfigure }: { onConfigure: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">{t("settings-sso:empty.title")}</h2>
      <p className="text-sm text-slate-600">{t("settings-sso:empty.body")}</p>
      <Button type="button" className="self-start font-semibold" onClick={onConfigure}>
        {t("settings-sso:empty.cta")}
      </Button>
    </section>
  );
}

export function SsoSettingsView({ state }: { state: SsoViewState }) {
  const { t } = useTranslation();

  function renderBody() {
    switch (state.kind) {
      case "loading":
        return <SkeletonForm fields={4} />;
      case "forbidden":
        return <ForbiddenCard icon={KeyRound} />;
      case "error":
        return <PageError onRetry={state.onRetry} heading={t("settings-sso:page.load_error")} />;
      case "empty":
        return <EmptyCard onConfigure={state.onConfigure} />;
      case "read":
        return <SsoDetailCard provider={state.provider} onEdit={state.onEdit} onDelete={state.onDelete} />;
    }
  }

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("settings-sso:page.title")}</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">{t("settings-sso:page.intro")}</p>
      </header>
      {renderBody()}
    </div>
  );
}

export function SettingsSsoPage() {
  const { isOwner, isLoading: isRoleLoading } = useIsOwner();
  const { data, isPending, isError, refetch } = useSsoSettings(isOwner);

  function currentState(): SsoViewState {
    if (isRoleLoading) return { kind: "loading" };
    if (!isOwner) return { kind: "forbidden" };
    if (isError) return { kind: "error", onRetry: () => void refetch() };
    if (isPending || !data) return { kind: "loading" };
    if (data.provider === null) return { kind: "empty", onConfigure: () => undefined };
    return { kind: "read", provider: data.provider };
  }

  return <SsoSettingsView state={currentState()} />;
}
