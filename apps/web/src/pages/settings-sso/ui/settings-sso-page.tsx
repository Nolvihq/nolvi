import { useEffect, useRef, useState } from "react";
import type { Ref } from "react";
import { KeyRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CreateSsoProviderInput, SsoProviderDto, UpdateSsoProviderInput } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { ForbiddenCard, PageError, SkeletonForm } from "@/shared/ui/page-states";
import { toast } from "@/shared/ui/sonner";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import {
  useCreateSsoProvider,
  useDeleteSsoProvider,
  useSsoDomainVerification,
  useSsoSettings,
  useUpdateSsoProvider,
  useVerifySsoDomains,
} from "@/entities/sso/api";
import { ssoPageState, ssoVerificationError } from "@/entities/sso/model";
import { DomainVerificationCard, type DomainVerificationCardProps } from "./domain-verification-card";
import { SsoDetailCard, type DeleteSsoDialogProps } from "./sso-detail-card";
import { SsoForm, type SsoFormProps } from "./sso-form";

// SettingsSsoPage : page /settings/sso (SSO-01). Réservée à l'owner : la requête du fournisseur n'est envoyée que
// pour lui (useIsOwner est fail closed), le serveur répond 403 aux autres de toute façon.
// Un seul fournisseur par org (D8) : la page ne liste jamais de fournisseurs.

// État affiché, un seul à la fois. `SsoSettingsView` ne connaît ni le réseau ni le rôle : la page décide.
export type SsoViewState =
  | { kind: "loading" }
  | { kind: "forbidden" }
  | { kind: "error"; onRetry: () => void }
  | { kind: "empty"; onConfigure: () => void; ctaRef?: Ref<HTMLButtonElement> }
  | { kind: "create"; form: SsoFormProps }
  | { kind: "edit"; form: SsoFormProps }
  | {
      kind: "read";
      provider: SsoProviderDto;
      onEdit?: () => void;
      onDelete?: () => void;
      deleteDialog?: Omit<DeleteSsoDialogProps, "providerId">;
      headingRef?: Ref<HTMLHeadingElement>;
      /** D9 : carte de preuve DNS, présente seulement pour l'owner d'un fournisseur non prouvé. */
      domainVerification?: DomainVerificationCardProps;
    };

function EmptyCard({ onConfigure, ctaRef }: { onConfigure: () => void; ctaRef?: Ref<HTMLButtonElement> }) {
  const { t } = useTranslation();
  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">{t("settings-sso:empty.title")}</h2>
      <p className="text-sm text-slate-600">{t("settings-sso:empty.body")}</p>
      <Button ref={ctaRef} type="button" className="self-start font-semibold" onClick={onConfigure}>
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
        return <EmptyCard onConfigure={state.onConfigure} ctaRef={state.ctaRef} />;
      case "create":
      case "edit":
        return <SsoForm {...state.form} />;
      case "read":
        return (
          <div className="flex flex-col gap-6">
            <SsoDetailCard
              provider={state.provider}
              onEdit={state.onEdit}
              onDelete={state.onDelete}
              deleteDialog={state.deleteDialog}
              headingRef={state.headingRef}
            />
            {state.domainVerification && <DomainVerificationCard {...state.domainVerification} />}
          </div>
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
  const { mutate: remove, isPending: isDeletePending } = useDeleteSsoProvider();
  const provider = data?.provider ?? null;
  // D9 : le jeton n'est demandé que pour l'owner d'un fournisseur non prouvé (la route répond 409 une fois prouvé).
  const needsDomainProof = isOwner && provider !== null && !provider.domainVerified;
  const domainVerificationQuery = useSsoDomainVerification(needsDomainProof);
  const { mutate: verify, isPending: isVerifyPending, error: verifyError, reset: resetVerify } = useVerifySsoDomains();
  const { t } = useTranslation();
  const [isCreating, setIsCreating] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [shouldFocusHeading, setShouldFocusHeading] = useState(false);
  const [shouldFocusCta, setShouldFocusCta] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const ctaRef = useRef<HTMLButtonElement>(null);
  const providerDomains = provider?.domains;
  const domainVerificationError = domainVerificationQuery.error;

  // Après une création ou une modification, le focus passe au titre de la carte de lecture une fois rendue.
  useEffect(() => {
    if (shouldFocusHeading && provider) {
      headingRef.current?.focus();
      setShouldFocusHeading(false);
    }
  }, [shouldFocusHeading, provider]);

  // Après une suppression, le focus passe au bouton de configuration de l'état vide une fois rendu.
  useEffect(() => {
    if (shouldFocusCta && !provider) {
      ctaRef.current?.focus();
      setShouldFocusCta(false);
    }
  }, [shouldFocusCta, provider]);

  // D9 : un 409 « déjà prouvé » sur la lecture du jeton veut dire que le cache du fournisseur est en retard : relu.
  useEffect(() => {
    if (!domainVerificationError || !providerDomains) return;
    if (ssoVerificationError(domainVerificationError, providerDomains).refresh === "provider") void refetch();
  }, [domainVerificationError, providerDomains, refetch]);

  // D9 : succès, la carte disparaît (le fournisseur prouvé remplace le cache) et le focus va au titre de la carte de
  // lecture. Échec : déjà prouvé, le fournisseur est relu ; jeton expiré, la nouvelle valeur est relue sous l'erreur.
  function handleVerify() {
    if (!provider) return;
    const domains = provider.domains;
    verify(undefined, {
      onSuccess: () => {
        toast.success(t("settings-sso:toast.domains_verified"));
        setShouldFocusHeading(true);
      },
      onError: (error) => {
        const { refresh } = ssoVerificationError(error, domains);
        if (refresh === "provider") void refetch();
        if (refresh === "token") void domainVerificationQuery.refetch();
      },
    });
  }

  function domainVerificationBundle(current: SsoProviderDto): DomainVerificationCardProps | undefined {
    if (!needsDomainProof) return undefined;
    const common = {
      domains: current.domains,
      isVerifying: isVerifyPending,
      verifyError,
      onVerify: handleVerify,
    };
    if (domainVerificationQuery.data) {
      return { ...common, status: { kind: "ready", verification: domainVerificationQuery.data } };
    }
    if (domainVerificationQuery.isError) {
      return { ...common, status: { kind: "error", onRetry: () => void domainVerificationQuery.refetch() } };
    }
    return { ...common, status: { kind: "loading" } };
  }

  function handleSubmit(input: CreateSsoProviderInput) {
    create(input, {
      onSuccess: () => {
        resetVerify();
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
        resetVerify();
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

  // Le dialogue reste ouvert pendant la requête (boutons désactivés) : un clic dehors ou Échap ne l'interrompt pas.
  function handleDeleteOpenChange(open: boolean) {
    if (!isDeletePending) setIsDeleteOpen(open);
  }

  // Succès : état vide et focus sur son bouton. Échec : le dialogue se ferme, la carte reste telle quelle (le message
  // du serveur n'est jamais affiché).
  function handleDeleteConfirm() {
    remove(undefined, {
      onSuccess: () => {
        resetVerify();
        toast.success(t("settings-sso:toast.deleted"));
        setIsDeleteOpen(false);
        setIsEditing(false);
        setShouldFocusCta(true);
      },
      onError: () => {
        setIsDeleteOpen(false);
        toast.error(t("settings-sso:errors.delete_failed"));
      },
    });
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
        return {
          kind: "read",
          provider,
          headingRef,
          onEdit: handleEdit,
          onDelete: () => setIsDeleteOpen(true),
          deleteDialog: {
            open: isDeleteOpen,
            isPending: isDeletePending,
            onOpenChange: handleDeleteOpenChange,
            onConfirm: handleDeleteConfirm,
          },
          domainVerification: domainVerificationBundle(provider),
        };
      case "empty":
        return { kind: "empty", onConfigure: () => setIsCreating(true), ctaRef };
    }
  }

  return <SsoSettingsView state={currentState()} />;
}
