import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertCircle, AlertTriangle, ExternalLink, FileCheck2 } from "lucide-react";
import type { EInvoiceConnectionDto } from "@kessel/shared";
import { toast } from "@/shared/ui/sonner";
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
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { ForbiddenCard, PageError, SkeletonForm } from "@/shared/ui/page-states";
import { formatDate, formatDateTime } from "@/shared/lib/format";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import {
  useConnectEInvoice,
  useDisconnectEInvoice,
  useEInvoiceConnection,
  useTestEInvoice,
} from "@/entities/einvoicing/connection-api";
import {
  connectionCardState,
  connectionErrorFrom,
  connectionErrorKey,
  formatSiren,
  type ConnectionCardError,
} from "@/entities/einvoicing/connection-model";
import { ReadinessSection } from "./readiness-section";

// SettingsEinvoicingPage : page /settings/einvoicing (06-UI-SPEC S1 et S1a, EINV-01, D-12).
// Réservée à l'owner : un autre rôle voit ForbiddenCard, sans requête de lecture (A-11). Le serveur reste
// l'autorité (403) : la page met en forme le DTO, elle ne calcule ni rôle, ni statut, ni périmètre.
// Tous les textes viennent du catalogue `einvoicing`, résolus à l'appel. Le secret client est en écriture seule :
// jamais pré-rempli, vidé à chaque soumission, jamais conservé dans le cache de mutation (D-05, T-06-534).

const PROVIDER_NAME = "SUPER PDP"; // texte fixe tant qu'aucun second adaptateur n'existe (A-15)
const PROVIDER_URL = "https://www.superpdp.tech";
const LEGAL_IDENTITY_PATH = "/settings/legal";
// Ancre de la carte de connexion : cible des liens en page de l'état de préparation (07-UI-SPEC S2).
const CONNECTION_ANCHOR_ID = "einvoicing-connection";
const CLIENT_ID_FIELD = "einvoicing-client-id";
const CLIENT_SECRET_FIELD = "einvoicing-client-secret";
const CLIENT_ID_MAX_LENGTH = 200;
const CLIENT_SECRET_MAX_LENGTH = 500;

const PILL_GREEN = "bg-green-100 text-green-700";
const PILL_AMBER = "bg-amber-100 text-amber-700";
const SOFT_RED_BUTTON = "border-red-200 bg-red-50 text-red-700 hover:bg-red-100";

export type PendingAction = "connect" | "test" | null;

interface CredentialsInput {
  clientId: string;
  clientSecret: string;
}

export interface ConnectionCardProps {
  dto: EInvoiceConnectionDto;
  // Formulaire de remplacement ouvert (état connecté) ; vide et à rétablir l'ouvrent d'office.
  formOpen: boolean;
  pending: PendingAction;
  error: ConnectionCardError | null;
  disconnectOpen: boolean;
  disconnectPending: boolean;
  onOpenForm: () => void;
  onCloseForm: () => void;
  onSubmit: (input: CredentialsInput) => Promise<void> | void;
  onTest: () => void;
  onDisconnectOpenChange: (open: boolean) => void;
  onDisconnectConfirm: () => void;
}

type Tone = "warning" | "error";

const NOTICE_TONES: Record<Tone, { box: string; role: "status" | "alert" }> = {
  warning: { box: "border-amber-300 bg-amber-50 text-amber-700", role: "status" },
  error: { box: "border-red-200 bg-red-50 text-red-700", role: "alert" },
};

function Notice({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  const { box, role } = NOTICE_TONES[tone];
  const Icon = tone === "error" ? AlertCircle : AlertTriangle;
  return (
    <div role={role} className={`flex items-start gap-2 rounded-md border p-3 text-xs ${box}`}>
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 break-words">{children}</p>
    </div>
  );
}

// Phrase du code connu, jamais le message de la plateforme (T-06-535) ; après une connexion ou un remplacement
// échoué, on précise que rien n'a été enregistré (A-16).
function ErrorNotice({ error }: { error: ConnectionCardError }) {
  const { t } = useTranslation();
  const phrase = t(connectionErrorKey(error.code), {
    paSiren: formatSiren(error.paSiren),
    orgSiren: formatSiren(error.orgSiren),
  });
  return (
    <Notice tone="error">
      {phrase}
      {error.during === "connect" && ` ${t("einvoicing:error.nothing_saved")}`}
    </Notice>
  );
}

interface CredentialsFormProps {
  submitKey: "einvoicing:action.connect" | "einvoicing:action.save_replace";
  pending: PendingAction;
  disabled: boolean;
  onSubmit: (input: CredentialsInput) => Promise<void> | void;
  actions?: React.ReactNode;
}

function CredentialsForm({ submitKey, pending, disabled, onSubmit, actions }: CredentialsFormProps) {
  const { t } = useTranslation();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const isConnecting = pending === "connect";

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (disabled) return;
    const input = { clientId: clientId.trim(), clientSecret };
    // Le secret est vidé dès la soumission, succès ou échec ; l'identifiant reste pour retenter après un échec.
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
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={disabled} aria-busy={isConnecting}>
          {isConnecting ? t("einvoicing:action.connect_pending") : t(submitKey)}
        </Button>
        {actions}
      </div>
    </form>
  );
}

function EmptyIntro() {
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

function ConnectionRows({ dto }: { dto: EInvoiceConnectionDto }) {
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

function SirenMissingNotice() {
  const { t } = useTranslation();
  return (
    <Notice tone="warning">
      {t("einvoicing:notice.siren_missing")}{" "}
      <Link to={LEGAL_IDENTITY_PATH} className="text-slate-900 underline underline-offset-2">
        {t("einvoicing:notice.siren_missing_link")}
      </Link>
    </Notice>
  );
}

type DisconnectDialogProps = Pick<
  ConnectionCardProps,
  "disconnectOpen" | "disconnectPending" | "onDisconnectOpenChange" | "onDisconnectConfirm"
>;

// Le dialogue ne se ferme qu'à la réussite : Radix ferme l'AlertDialog au clic sur l'action, on retient la
// fermeture (preventDefault) et la page la commande après la réponse du serveur.
function DisconnectDialog({
  disconnectOpen,
  disconnectPending,
  onDisconnectOpenChange,
  onDisconnectConfirm,
}: DisconnectDialogProps) {
  const { t } = useTranslation();

  function handleConfirm(event: React.MouseEvent) {
    event.preventDefault();
    onDisconnectConfirm();
  }

  return (
    <AlertDialog
      open={disconnectOpen}
      onOpenChange={(open) => {
        if (!disconnectPending) onDisconnectOpenChange(open);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("einvoicing:disconnect.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("einvoicing:disconnect.body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={disconnectPending}>{t("common:actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleConfirm}
            disabled={disconnectPending}
            aria-busy={disconnectPending}
            className={`border ${SOFT_RED_BUTTON}`}
          >
            {t("einvoicing:disconnect.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function StatusPill({ state }: { state: ReturnType<typeof connectionCardState> }) {
  const { t } = useTranslation();
  if (state === "connected") return <Badge className={PILL_GREEN}>{t("einvoicing:connection_status.connected")}</Badge>;
  if (state === "blocked") return <Badge className={PILL_AMBER}>{t("einvoicing:connection_status.blocked")}</Badge>;
  return null;
}

// ConnectionCard : affichage de la carte de connexion, un seul état à la fois (S1a). Exporté pour la spec de rendu.
export function ConnectionCard(props: ConnectionCardProps) {
  const { t } = useTranslation();
  const { dto, formOpen, pending, error, disconnectPending, onOpenForm, onCloseForm, onSubmit, onTest } = props;
  const state = connectionCardState(dto);
  const isBusy = pending !== null || disconnectPending;
  const hasConnection = state === "connected" || state === "blocked";
  // Le formulaire est ouvert d'office sans connexion et quand les identifiants sont refusés ; absent sans SIREN d'org.
  const showForm = state === "empty" || state === "blocked" || (state === "connected" && formOpen);

  const disconnectButton = (
    <Button
      type="button"
      variant="outline"
      className={SOFT_RED_BUTTON}
      disabled={isBusy}
      onClick={() => props.onDisconnectOpenChange(true)}
    >
      {t("einvoicing:action.disconnect")}
    </Button>
  );

  const formActions =
    state === "connected" ? (
      <Button type="button" variant="ghost" disabled={isBusy} onClick={onCloseForm}>
        {t("common:actions.cancel")}
      </Button>
    ) : state === "blocked" ? (
      disconnectButton
    ) : null;

  return (
    <section
      id={CONNECTION_ANCHOR_ID}
      className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">{t("einvoicing:connection.title")}</h2>
        <StatusPill state={state} />
      </div>

      {state === "siren_missing" && <SirenMissingNotice />}
      {state === "blocked" && <Notice tone="warning">{t("einvoicing:notice.blocked")}</Notice>}
      {hasConnection && dto.env === "sandbox" && <Notice tone="warning">{t("einvoicing:notice.sandbox")}</Notice>}

      {state === "empty" && <EmptyIntro />}
      {hasConnection && <ConnectionRows dto={dto} />}
      {error !== null && <ErrorNotice error={error} />}

      {showForm && (
        <CredentialsForm
          submitKey={hasConnection ? "einvoicing:action.save_replace" : "einvoicing:action.connect"}
          pending={pending}
          disabled={isBusy}
          onSubmit={onSubmit}
          actions={formActions}
        />
      )}

      {state === "connected" && !showForm && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={isBusy} aria-busy={pending === "test"} onClick={onTest}>
            {pending === "test" ? t("einvoicing:action.test_pending") : t("einvoicing:action.test")}
          </Button>
          <Button type="button" variant="outline" disabled={isBusy} onClick={onOpenForm}>
            {t("einvoicing:action.replace")}
          </Button>
          {disconnectButton}
        </div>
      )}

      <DisconnectDialog
        disconnectOpen={props.disconnectOpen}
        disconnectPending={disconnectPending}
        onDisconnectOpenChange={props.onDisconnectOpenChange}
        onDisconnectConfirm={props.onDisconnectConfirm}
      />
    </section>
  );
}

function ConnectionBody() {
  const { t } = useTranslation();
  const { data, isPending, isError, refetch } = useEInvoiceConnection(true);
  const connect = useConnectEInvoice();
  const test = useTestEInvoice();
  const disconnect = useDisconnectEInvoice();
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState<ConnectionCardError | null>(null);
  const [disconnectOpen, setDisconnectOpen] = useState(false);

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

  async function handleSubmit(input: CredentialsInput) {
    setError(null);
    try {
      await connect.mutateAsync(input);
      toast.success(t("einvoicing:toast.connected"));
      setFormOpen(false);
    } catch (failure: unknown) {
      setError(connectionErrorFrom("connect", failure));
    } finally {
      // Aucune variable de mutation (donc aucun secret) ne reste dans le cache (T-06-534).
      connect.reset();
    }
  }

  async function handleTest() {
    setError(null);
    try {
      await test.mutateAsync();
      toast.success(t("einvoicing:toast.tested"));
    } catch (failure: unknown) {
      setError(connectionErrorFrom("test", failure));
    } finally {
      test.reset();
    }
  }

  async function handleDisconnect() {
    try {
      await disconnect.mutateAsync();
      toast.success(t("einvoicing:toast.disconnected"));
      setDisconnectOpen(false);
      setFormOpen(false);
      setError(null);
    } catch {
      toast.error(t("einvoicing:toast.request_failed"));
    } finally {
      disconnect.reset();
    }
  }

  function pendingAction(): PendingAction {
    if (connect.isPending) return "connect";
    if (test.isPending) return "test";
    return null;
  }

  return (
    <ConnectionCard
      dto={data}
      formOpen={formOpen}
      pending={pendingAction()}
      error={error}
      disconnectOpen={disconnectOpen}
      disconnectPending={disconnect.isPending}
      onOpenForm={() => {
        setError(null);
        setFormOpen(true);
      }}
      onCloseForm={() => {
        setError(null);
        setFormOpen(false);
      }}
      onSubmit={handleSubmit}
      onTest={() => void handleTest()}
      onDisconnectOpenChange={setDisconnectOpen}
      onDisconnectConfirm={() => void handleDisconnect()}
    />
  );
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
    return (
      <>
        <ReadinessSection />
        <ConnectionBody />
      </>
    );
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
