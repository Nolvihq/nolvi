import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, FileCheck2 } from "lucide-react";
import type { EInvoiceConnectionDto } from "@kessel/shared";
import { toast } from "@/shared/ui/sonner";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { ForbiddenCard, PageError, SkeletonForm } from "@/shared/ui/page-states";
import { formatDate, formatDateTime } from "@/shared/lib/format";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useConnectEInvoice, useEInvoiceConnection } from "@/entities/einvoicing/connection-api";
import { connectionCardState, formatSiren } from "@/entities/einvoicing/connection-model";

// SettingsEinvoicingPage : page /settings/einvoicing (06-UI-SPEC S1, EINV-01, D-12).
// Réservée à l'owner : un autre rôle voit ForbiddenCard, sans requête de lecture (A-11). Le serveur reste
// l'autorité (403) : la page met en forme le DTO, elle ne calcule ni rôle, ni statut, ni périmètre.
// Tous les textes viennent du catalogue `einvoicing`, résolus à l'appel.

const PROVIDER_NAME = "SUPER PDP"; // texte fixe tant qu'aucun second adaptateur n'existe (A-15)
const PROVIDER_URL = "https://www.superpdp.tech";
const CLIENT_ID_FIELD = "einvoicing-client-id";
const CLIENT_SECRET_FIELD = "einvoicing-client-secret";
const CLIENT_ID_MAX_LENGTH = 200;
const CLIENT_SECRET_MAX_LENGTH = 500;

const PILL_GREEN = "bg-green-100 text-green-700";
const PILL_AMBER = "bg-amber-100 text-amber-700";

type PendingAction = "connect" | null;

export interface ConnectionCardProps {
  dto: EInvoiceConnectionDto;
  pending: PendingAction;
  onSubmit: (input: { clientId: string; clientSecret: string }) => Promise<void> | void;
}

function CredentialsForm({ pending, onSubmit }: Pick<ConnectionCardProps, "pending" | "onSubmit">) {
  const { t } = useTranslation();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const isPending = pending === "connect";

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (isPending) return;
    const input = { clientId: clientId.trim(), clientSecret };
    // Le secret est vidé dès la soumission, succès ou échec : il ne reste jamais dans l'état du composant (D-05).
    setClientSecret("");
    await onSubmit(input);
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void handleSubmit(event)}>
      <div className="flex flex-col gap-2">
        <Label htmlFor={CLIENT_ID_FIELD}>{t("einvoicing:field.client_id")}</Label>
        <Input
          id={CLIENT_ID_FIELD}
          type="text"
          value={clientId}
          onChange={(event) => setClientId(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          required
          maxLength={CLIENT_ID_MAX_LENGTH}
          className="min-w-0"
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={CLIENT_SECRET_FIELD}>{t("einvoicing:field.client_secret")}</Label>
        <Input
          id={CLIENT_SECRET_FIELD}
          type="password"
          value={clientSecret}
          onChange={(event) => setClientSecret(event.target.value)}
          autoComplete="new-password"
          spellCheck={false}
          required
          maxLength={CLIENT_SECRET_MAX_LENGTH}
          className="min-w-0"
        />
        <p className="text-xs text-slate-500">{t("einvoicing:field.client_secret_help")}</p>
      </div>
      <p className="text-xs text-slate-500">{t("einvoicing:connection.scope_note")}</p>
      <p className="text-xs text-slate-500">{t("einvoicing:connection.pricing_hint")}</p>
      <div>
        <Button type="submit" disabled={isPending} aria-busy={isPending}>
          {isPending ? t("einvoicing:action.connect_pending") : t("einvoicing:action.connect")}
        </Button>
      </div>
    </form>
  );
}

function EmptyState({ pending, onSubmit }: Pick<ConnectionCardProps, "pending" | "onSubmit">) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex flex-col items-center gap-2 text-center">
        <FileCheck2 className="h-10 w-10 text-slate-300" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-slate-900">{t("einvoicing:empty.heading")}</h3>
        <p className="text-sm text-slate-500">{t("einvoicing:empty.body")}</p>
      </div>
      <p className="text-sm text-slate-900">
        <span className="text-slate-500">{t("einvoicing:row.platform")}</span> {PROVIDER_NAME}
      </p>
      <p className="text-xs text-slate-500">
        {t("einvoicing:provider.help")}{" "}
        <a
          href={PROVIDER_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-slate-900 underline underline-offset-2"
        >
          {t("einvoicing:provider.link")}
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </p>
      <CredentialsForm pending={pending} onSubmit={onSubmit} />
    </>
  );
}

function DefinitionRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
      <dt className="w-48 shrink-0 text-sm text-slate-500">{label}</dt>
      <dd className="min-w-0 text-sm text-slate-900">{children}</dd>
    </div>
  );
}

function ConnectedState({ dto }: { dto: EInvoiceConnectionDto }) {
  const { t } = useTranslation();
  const isSandbox = dto.env === "sandbox";
  return (
    <dl className="flex flex-col gap-3">
      <DefinitionRow label={t("einvoicing:row.platform")}>{PROVIDER_NAME}</DefinitionRow>
      {dto.env !== null && (
        <DefinitionRow label={t("einvoicing:row.environment")}>
          <Badge className={isSandbox ? PILL_AMBER : PILL_GREEN}>
            {isSandbox ? t("einvoicing:env.sandbox") : t("einvoicing:env.production")}
          </Badge>
        </DefinitionRow>
      )}
      {dto.companySiren !== null && (
        <DefinitionRow label={t("einvoicing:row.company_siren")}>
          <span className="tabular-nums">{formatSiren(dto.companySiren)}</span>
        </DefinitionRow>
      )}
      {dto.lastTestAt !== null && (
        <DefinitionRow label={t("einvoicing:row.last_test")}>
          <span className="tabular-nums">
            {t(dto.lastTestOk === false ? "einvoicing:last_test.failed" : "einvoicing:last_test.ok", {
              date: formatDateTime(dto.lastTestAt),
            })}
          </span>
        </DefinitionRow>
      )}
      {dto.activatedAt !== null && (
        <DefinitionRow label={t("einvoicing:row.sending_since")}>
          <span className="tabular-nums">{formatDate(dto.activatedAt)}</span>
        </DefinitionRow>
      )}
      <DefinitionRow label={t("einvoicing:row.credentials")}>{t("einvoicing:row.credentials_value")}</DefinitionRow>
    </dl>
  );
}

// ConnectionCard : affichage pur de la carte de connexion, exporté pour la spec de rendu.
export function ConnectionCard({ dto, pending, onSubmit }: ConnectionCardProps) {
  const { t } = useTranslation();
  const state = connectionCardState(dto);

  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">{t("einvoicing:connection.title")}</h2>
        {state === "connected" && <Badge className={PILL_GREEN}>{t("einvoicing:connection_status.connected")}</Badge>}
      </div>
      {state === "connected" ? <ConnectedState dto={dto} /> : <EmptyState pending={pending} onSubmit={onSubmit} />}
    </section>
  );
}

function ConnectionBody() {
  const { t } = useTranslation();
  const { data, isPending, isError, refetch } = useEInvoiceConnection(true);
  const connect = useConnectEInvoice();

  if (isPending) return <SkeletonForm fields={3} />;
  if (isError) {
    return (
      <PageError
        onRetry={() => void refetch()}
        heading={t("einvoicing:load_error.heading")}
        body={t("common:states.error.body")}
        retryLabel={t("common:states.error.retry")}
      />
    );
  }

  async function handleSubmit(input: { clientId: string; clientSecret: string }) {
    try {
      await connect.mutateAsync(input);
      toast.success(t("einvoicing:toast.connected"));
    } catch {
      toast.error(t("einvoicing:error.unknown"));
    } finally {
      // Aucune variable de mutation (donc aucun secret) ne reste dans le cache (T-06-534).
      connect.reset();
    }
  }

  return <ConnectionCard dto={data} pending={connect.isPending ? "connect" : null} onSubmit={handleSubmit} />;
}

export function SettingsEinvoicingPage() {
  const { t } = useTranslation();
  const { isOwner, isLoading } = useIsOwner();

  function renderBody() {
    if (isLoading) return <SkeletonForm fields={3} />;
    if (!isOwner) {
      return (
        <ForbiddenCard
          icon={FileCheck2}
          heading={t("common:states.forbidden.heading")}
          body={t("common:states.forbidden.body")}
        />
      );
    }
    return <ConnectionBody />;
  }

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("einvoicing:page.title")}</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">{t("einvoicing:page.intro")}</p>
      </header>
      {renderBody()}
    </div>
  );
}
