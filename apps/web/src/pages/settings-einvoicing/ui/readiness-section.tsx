import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Circle } from "lucide-react";
import { EINVOICING_DEADLINE, type EInvoicingReadinessDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { PageError } from "@/shared/ui/page-states";
import { Separator } from "@/shared/ui/separator";
import { Skeleton } from "@/shared/ui/skeleton";
import { EM_DASH, formatDate, formatDateLong, formatDateTime, formatNumber } from "@/shared/lib/format";
import { useEInvoicingReadiness } from "@/entities/einvoicing/readiness-api";
import {
  clientsBlockState,
  connectionBlockView,
  countdownView,
  daysUntilDeadline,
  invoiceCountRows,
  invoicesBlockState,
  providerLabel,
  type BlockState,
} from "@/entities/einvoicing/readiness-model";
import { TRANSMISSION_HUE_CLASS, transmissionBadge } from "@/entities/einvoicing/transmission-model";
import { legalItemLabel } from "@/entities/invoice/status";

// ReadinessSection : état de préparation « prêt pour le 1er septembre 2027 » en tête de /settings/einvoicing
// (07-UI-SPEC S2, EINV-07, D-10 à D-13). Le verdict et chaque bloc viennent de l'API : le web met en forme,
// il ne recalcule ni verdict, ni compte, ni périmètre (D-13, T-07-54).
// Tous les textes viennent du catalogue `einvoicing`, résolus à l'appel (la date de l'échéance aussi).

const LEGAL_IDENTITY_PATH = "/settings/legal";
const CONNECTION_ANCHOR = "#einvoicing-connection"; // id de la carte de connexion de la page
const CLIENTS_PATH = "/organisations"; // aucun filtre n'existe : le lien mène à la liste (A-12)
const MAX_LATEST_ERRORS = 3;
const PILL_GREEN = "bg-green-100 text-green-700";
const PILL_AMBER = "bg-amber-100 text-amber-700";
const LINK_CLASS = "text-xs text-slate-900 underline underline-offset-2 hover:no-underline";
const CARD_CLASS = "flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6";
const TITLE_ID = "einvoicing-readiness-title";

function StateIcon({ state }: { state: BlockState }) {
  const { t } = useTranslation();
  const icon =
    state === "done" ? (
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />
    ) : state === "todo" ? (
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
    ) : (
      <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />
    );
  const word =
    state === "done"
      ? t("einvoicing:readiness.state.done")
      : state === "todo"
        ? t("einvoicing:readiness.state.todo")
        : t("einvoicing:readiness.state.info");
  return (
    <>
      {icon}
      <span className="sr-only">{word}</span>
    </>
  );
}

interface BlockProps {
  id: string;
  title: string;
  state: BlockState;
  children: React.ReactNode;
}

// Une rangée : icône d'état (la première ligne reste alignée sur l'icône) et mot d'état réservé aux lecteurs d'écran.
function Block({ id, title, state, children }: BlockProps) {
  return (
    <section aria-labelledby={id} className="flex items-start gap-2">
      <StateIcon state={state} />
      <div className="flex min-w-0 flex-col gap-1">
        <h3 id={id} className="text-sm font-semibold text-slate-900">
          {title}
        </h3>
        {children}
      </div>
    </section>
  );
}

function LegalBlock({ legal }: { legal: EInvoicingReadinessDto["legal"] }) {
  const { t } = useTranslation();
  const isDone = legal.state === "done";
  const labels = legal.missing.map((item) => legalItemLabel(item)).join(", ");
  return (
    <Block id="einvoicing-readiness-legal" title={t("einvoicing:readiness.legal.title")} state={legal.state}>
      {isDone ? (
        <p className="text-sm text-slate-500">{t("einvoicing:readiness.legal.ok")}</p>
      ) : (
        <>
          <p className="min-w-0 break-words text-sm text-slate-900">
            {t("einvoicing:readiness.legal.todo", { count: legal.missing.length, labels })}
          </p>
          <Link to={LEGAL_IDENTITY_PATH} className={LINK_CLASS}>
            {t("legal:missing.complete_in_legal")}
          </Link>
        </>
      )}
    </Block>
  );
}

function CountdownRow({ now }: { now: Date }) {
  const { t } = useTranslation();
  const view = countdownView(daysUntilDeadline(now));
  const date = formatDateLong(EINVOICING_DEADLINE);
  if (view.kind === "today") {
    return <p className="text-sm font-semibold text-slate-900">{t("einvoicing:readiness.countdown.today", { date })}</p>;
  }
  if (view.kind === "passed") {
    return <p className="text-sm text-slate-600">{t("einvoicing:readiness.countdown.passed", { date })}</p>;
  }
  return (
    <div className="flex flex-col">
      <p className="flex items-baseline gap-2">
        <span className="text-xl font-semibold tabular-nums text-slate-900">{formatNumber(view.days)}</span>
        <span className="text-sm text-slate-900">{t("einvoicing:readiness.countdown.value_unit", { count: view.days })}</span>
      </p>
      <p className="text-xs text-slate-500">{t("einvoicing:readiness.countdown.until", { date })}</p>
    </div>
  );
}

function ConnectionBlock({ connection }: { connection: EInvoicingReadinessDto["connection"] }) {
  const { t } = useTranslation();
  const view = connectionBlockView(connection);
  const isDone = view.state === "done";
  return (
    <Block id="einvoicing-readiness-connection" title={t("einvoicing:readiness.connection.title")} state={view.state}>
      <p className={isDone ? "text-sm text-slate-500" : "min-w-0 break-words text-sm text-slate-900"}>
        {t(view.messageKey, {
          platform: providerLabel(connection.provider),
          date: formatDateTime(connection.lastTestAt),
        })}
      </p>
      {view.linkKey !== null && (
        <a href={CONNECTION_ANCHOR} className={LINK_CLASS}>
          {t(view.linkKey)}
        </a>
      )}
    </Block>
  );
}

function LatestErrors({ errors }: { errors: EInvoicingReadinessDto["invoices"]["latestErrors"] }) {
  const { t } = useTranslation();
  if (errors.length === 0) return null;
  return (
    <div className="mt-1 flex flex-col gap-1">
      <h4 className="text-xs font-semibold text-slate-500">{t("einvoicing:readiness.invoices.errors_title")}</h4>
      <ul role="list" className="flex flex-col gap-1">
        {errors.slice(0, MAX_LATEST_ERRORS).map((error) => {
          const badge = transmissionBadge(error.badge);
          return (
            <li key={error.invoiceId} className="flex flex-wrap items-center gap-2">
              <Link
                to={`/invoices/${error.invoiceId}`}
                className="min-w-0 break-words text-sm text-slate-900 underline underline-offset-2 hover:no-underline"
              >
                {error.invoiceNumber ?? EM_DASH}
              </Link>
              <Badge className={TRANSMISSION_HUE_CLASS[badge.hue]}>{t(badge.labelKey)}</Badge>
              <span className="text-xs tabular-nums text-slate-500">{formatDate(error.at)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function InvoicesBlock({ invoices }: { invoices: EInvoicingReadinessDto["invoices"] }) {
  const { t } = useTranslation();
  const rows = invoiceCountRows(invoices);
  return (
    <Block
      id="einvoicing-readiness-invoices"
      title={t("einvoicing:readiness.invoices.title")}
      state={invoicesBlockState(invoices)}
    >
      {invoices.total === 0 ? (
        <p className="text-sm text-slate-500">{t("einvoicing:readiness.invoices.empty")}</p>
      ) : (
        <>
          <ul role="list" className="flex flex-col gap-1">
            {rows.map((row) => (
              <li key={row.group} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 text-sm text-slate-900">{t(row.labelKey)}</span>
                <Badge className={`tabular-nums ${TRANSMISSION_HUE_CLASS[row.hue]}`}>{formatNumber(row.count)}</Badge>
              </li>
            ))}
          </ul>
          <LatestErrors errors={invoices.latestErrors} />
        </>
      )}
    </Block>
  );
}

interface ClientCountRowProps {
  label: string;
  help: string;
  count: number;
  pillClass: string;
}

function ClientCountRow({ label, help, count, pillClass }: ClientCountRowProps) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 text-sm text-slate-900">{label}</span>
        <Badge className={`tabular-nums ${pillClass}`}>{formatNumber(count)}</Badge>
      </div>
      <p className="text-xs text-slate-500">{help}</p>
    </div>
  );
}

function ClientsBlock({ clients }: { clients: EInvoicingReadinessDto["clients"] }) {
  const { t } = useTranslation();
  const noSirenClass = clients.frenchWithoutSiren > 0 ? TRANSMISSION_HUE_CLASS.attention : TRANSMISSION_HUE_CLASS.success;
  return (
    <Block id="einvoicing-readiness-clients" title={t("einvoicing:readiness.clients.title")} state={clientsBlockState(clients)}>
      <ClientCountRow
        label={t("einvoicing:readiness.clients.no_siren")}
        help={t("einvoicing:readiness.clients.no_siren_help")}
        count={clients.frenchWithoutSiren}
        pillClass={noSirenClass}
      />
      <ClientCountRow
        label={t("einvoicing:readiness.clients.public")}
        help={t("einvoicing:readiness.clients.public_help")}
        count={clients.publicEntities}
        pillClass={TRANSMISSION_HUE_CLASS.neutral}
      />
      <Link to={CLIENTS_PATH} className={LINK_CLASS}>
        {t("einvoicing:readiness.clients.link")}
      </Link>
    </Block>
  );
}

function OverallPill({ overall }: { overall: EInvoicingReadinessDto["overall"] }) {
  const { t } = useTranslation();
  return overall === "ready" ? (
    <Badge className={PILL_GREEN}>{t("einvoicing:readiness.overall.ready")}</Badge>
  ) : (
    <Badge className={PILL_AMBER}>{t("einvoicing:readiness.overall.todo")}</Badge>
  );
}

// `now` : instant de référence du décompte, injectable pour les specs (par défaut l'instant du rendu).
export function ReadinessCard({ dto, now = new Date() }: { dto: EInvoicingReadinessDto; now?: Date }) {
  const { t } = useTranslation();
  const date = formatDateLong(EINVOICING_DEADLINE);
  return (
    <section aria-labelledby={TITLE_ID} className={CARD_CLASS}>
      <div className="flex flex-col gap-1">
        <div className="flex items-start justify-between gap-2">
          <h2 id={TITLE_ID} className="min-w-0 text-base font-semibold text-slate-900">
            {t("einvoicing:readiness.title", { date })}
          </h2>
          <OverallPill overall={dto.overall} />
        </div>
        <p className="text-xs text-slate-500">{t("einvoicing:readiness.intro")}</p>
      </div>
      <CountdownRow now={now} />
      <Separator />
      <LegalBlock legal={dto.legal} />
      <Separator />
      <ConnectionBlock connection={dto.connection} />
      <Separator />
      <InvoicesBlock invoices={dto.invoices} />
      <Separator />
      <ClientsBlock clients={dto.clients} />
    </section>
  );
}

export interface ReadinessSectionViewProps {
  data: EInvoicingReadinessDto | undefined;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
}

// Vue pure des quatre états de la requête : chargement et erreur sont propres à la section, la carte de connexion
// en dessous charge et échoue seule (S2).
export function ReadinessSectionView({ data, isPending, isError, onRetry }: ReadinessSectionViewProps) {
  const { t } = useTranslation();
  if (isError) {
    return (
      <div className="mb-6 max-w-xl rounded-lg border border-slate-200 bg-white p-6">
        <PageError
          onRetry={onRetry}
          heading={t("einvoicing:readiness.load_error.heading")}
          body={t("common:states.error.body")}
          retryLabel={t("common:states.error.retry")}
        />
      </div>
    );
  }
  if (isPending || data === undefined) return <Skeleton className="mb-6 h-64 w-full max-w-xl" />;
  return (
    <div className="mb-6 max-w-xl">
      <ReadinessCard dto={data} />
    </div>
  );
}

// Montée pour l'owner seulement (la page affiche ForbiddenCard aux autres) : la requête part donc toujours activée.
export function ReadinessSection() {
  const { data, isPending, isError, refetch } = useEInvoicingReadiness(true);
  return <ReadinessSectionView data={data} isPending={isPending} isError={isError} onRetry={() => void refetch()} />;
}
