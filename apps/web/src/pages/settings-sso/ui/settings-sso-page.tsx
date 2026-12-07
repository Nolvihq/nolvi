import { useEffect, useRef, useState } from "react";
import type { Ref } from "react";
import { KeyRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CreateSsoProviderInput, SsoProviderDto, UpdateSsoProviderInput } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { ForbiddenCard, PageError, SkeletonForm } from "@/shared/ui/page-states";
import { toast } from "@/shared/ui/sonner";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useCreateSsoProvider, useSsoSettings, useUpdateSsoProvider } from "@/entities/sso/api";
import { ssoPageState } from "@/entities/sso/model";
import { SsoDetailCard } from "./sso-detail-card";
import { SsoForm, type SsoFormProps } from "./sso-form";

// SettingsSsoPage : page /settings/sso (SSO-01). Réservée à l'owner : la requête du fournisseur n'est envoyée que
// pour lui (useIsOwner est fail closed), le serveur répond 403 aux autres de toute façon.
// Un seul fournisseur par org (D8) : la page ne liste jamais de fournisseurs.

// État affiché, un seul à la fois. `SsoSettingsView` ne connaît ni le réseau ni le rôle : la page décide.
export type SsoViewState =
  | { kind: "loading" }
  | { kind: "forbidden" }
  | { kind: "error"; onRetry: () => void }
  | { kind: "empty"; onConfigure: () => void }
  | { kind: "create"; form: SsoFormProps }
  | { kind: "edit"; form: SsoFormProps }
  | { kind: "read"; provider: SsoProviderDto; onEdit?: () => void; onDelete?: () => void; headingRef?: Ref<HTMLHeadingElement> };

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
      case "create":
      case "edit":
        return <SsoForm {...state.form} />;
      case "read":
        return (
          <SsoDetailCard
            provider={state.provider}
            onEdit={state.onEdit}
            onDelete={state.onDelete}
            headingRef={state.headingRef}
          />
        );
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
  const { mutate: create, isPending: isCreatePending, error: createError, reset: resetCreate } = useCreateSsoProvider();
  const { mutate: update, isPending: isUpdatePending, error: updateError, reset: resetUpdate } = useUpdateSsoProvider();
  const { t } = useTranslation();
  const [isCreating, setIsCreating] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [shouldFocusHeading, setShouldFocusHeading] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const provider = data?.provider ?? null;

  // Après une création ou une modification, le focus passe au titre de la carte de lecture une fois rendue.
  useEffect(() => {
    if (shouldFocusHeading && provider) {
      headingRef.current?.focus();
      setShouldFocusHeading(false);
    }
  }, [shouldFocusHeading, provider]);

  function handleSubmit(input: CreateSsoProviderInput) {
    create(input, {
      onSuccess: () => {
        toast.success(t("settings-sso:toast.created"));
        setIsCreating(false);
        setShouldFocusHeading(true);
      },
    });
  }

  function handleCancel() {
    resetCreate();
    setIsCreating(false);
  }

  function handleEdit() {
    resetUpdate();
    setIsEditing(true);
  }

  function handleUpdate(input: UpdateSsoProviderInput) {
    update(input, {
      onSuccess: () => {
        toast.success(t("settings-sso:toast.updated"));
        setIsEditing(false);
        setShouldFocusHeading(true);
      },
    });
  }

  function handleCancelEdit() {
    resetUpdate();
    setIsEditing(false);
  }

  function currentState(): SsoViewState {
    const page = ssoPageState({ isRoleLoading, isOwner, isError, isPending, hasProvider: provider !== null, isCreating });
    switch (page) {
      case "loading":
        return { kind: "loading" };
      case "forbidden":
        return { kind: "forbidden" };
      case "error":
        return { kind: "error", onRetry: () => void refetch() };
      case "create":
        return {
          kind: "create",
          form: {
            mode: "create",
            origin: window.location.origin,
            isPending: isCreatePending,
            submitError: createError,
            onSubmit: handleSubmit,
            onCancel: handleCancel,
          },
        };
      case "read":
        if (!provider) return { kind: "loading" };
        if (isEditing) {
          return {
            kind: "edit",
            form: {
              mode: "edit",
              provider,
              isPending: isUpdatePending,
              submitError: updateError,
              onSubmit: handleUpdate,
              onCancel: handleCancelEdit,
            },
          };
        }
        return { kind: "read", provider, headingRef, onEdit: handleEdit };
      case "empty":
        return { kind: "empty", onConfigure: () => setIsCreating(true) };
    }
  }

  return <SsoSettingsView state={currentState()} />;
}
