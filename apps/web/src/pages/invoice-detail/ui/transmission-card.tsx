import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertCircle, AlertTriangle, ChevronDown, ExternalLink, FileMinus, Loader2, RotateCw } from "lucide-react";
import type {
  ClientOrgDto,
  InvoiceCollectionDto,
  InvoiceDetailDto,
  InvoiceTransmissionDetailDto,
  InvoiceTransmissionEventDto,
} from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { formatDateTime } from "@/shared/lib/format";
import { useInvoiceTransmission, useResendCollection, useRetryTransmission } from "@/entities/einvoicing/transmission-api";
import {
  TRANSMISSION_HUE_CLASS,
  collectionPanel,
  eventLabelKey,
  eventMarkerClass,
  isPaEvent,
  splitTimeline,
  transmissionBadge,
} from "@/entities/einvoicing/transmission-model";
import type { InvoiceActionFlags } from "@/entities/invoice/model";
import { CreditNoteDialog } from "@/features/invoice-credit-note/ui/credit-note-dialog";
import { LegalMissingList } from "@/widgets/legal-missing-list/ui/legal-missing-list";
import { buyerChorusRefs } from "../lib/chorus-references";
import { creditNoteReason } from "./invoice-actions";

// Carte « Transmission à la plateforme » de la fiche facture (06-UI-SPEC S4, S4a, S4b, EINV-03, EINV-05, D-11, D-12).
// Hors brouillon, seulement si le DTO porte une transmission. Le web met en forme ce que l'API renvoie :
// il ne recalcule ni statut, ni périmètre, ni droit de renvoi (`canRetry` vient du serveur). Aucune action
// Modifier ni Réémettre : la seule correction d'une facture rejetée ou refusée est l'avoir (D-11).

const SETTINGS_PATH = "/settings/einvoicing";
const LINK_CLASS = "text-slate-900 underline underline-offset-2";
const PANEL_BASE = "mt-3 rounded-md border p-3 text-sm";
const PANEL_RED = `${PANEL_BASE} border-red-200 bg-red-50 text-red-700`;
const PANEL_AMBER = `${PANEL_BASE} border-amber-300 bg-amber-50 text-amber-700`;
// Portail de connexion Chorus Pro (dépôt et suivi des factures publiques), retenu à la place de l'adresse
// générique de l'UI-SPEC (A-20) : c'est là que l'utilisateur agit sur une facture publique.
const CHORUS_PRO_URL = "https://portail.chorus-pro.gouv.fr";
const HASH_TOKEN = "[[HASH]]";

const NOT_APPLICABLE_KEYS: Record<string, string> = {
  PRIVATE_BUYER: "einvoicing:not_applicable.private_buyer",
  FOREIGN_BUYER: "einvoicing:not_applicable.foreign_buyer",
  PUBLIC_ENTITY: "einvoicing:not_applicable.public_entity",
  CORRECTS_REJECTED_OR_REFUSED: "einvoicing:not_applicable.corrects_rejected",
  CORRECTS_UNACCEPTED: "einvoicing:not_applicable.corrects_unaccepted",
};

const FAILED_BODY_KEYS: Record<string, string> = {
  PRECHECK: "einvoicing:failed_precheck.body",
  RETRIES_EXHAUSTED: "einvoicing:failed_exhausted.body",
  FILE_NOT_READY: "einvoicing:failed_file.body",
  FILE_ALTERED: "einvoicing:failed_altered.body",
  CONNECTION_REPLACED: "einvoicing:failed_replaced.body",
};

// L'épuisement des essais est le seul échec rouge ; les autres échecs invitent à agir (ambre).
const RED_FAILURES = new Set(["RETRIES_EXHAUSTED", "FILE_ALTERED"]);

// Bouton désactivé expliqué : Tooltip sur un span focusable + texte sr-only relié par aria-describedby (B-04).
function DisabledWithReason({ reason, children }: { reason: string; children: ReactNode }) {
  const id = useId();
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" tabIndex={0} aria-describedby={id}>
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      <span id={id} className="sr-only">
        {reason}
      </span>
    </TooltipProvider>
  );
}

// L'empreinte est rendue en police mono au milieu de la phrase traduite : on coupe le texte à la place du jeton.
function FrozenLine({ hash }: { hash: string }) {
  const { t } = useTranslation();
  const [before = "", after = ""] = t("einvoicing:card.frozen", {
    hash: HASH_TOKEN,
    interpolation: { escapeValue: false },
  }).split(HASH_TOKEN);
  return (
    <p className="mt-1 text-xs text-slate-500">
      {before}
      <span className="break-all font-mono text-xs">{hash}</span>
      {after}
    </p>
  );
}

// Historique (S4c) : du plus récent au plus ancien (ordre du serveur), cinq événements puis dépliage. Le détail
// n'existe que pour les événements de la PA (motif en texte brut) : le `reason` d'un événement propre à Kessel
// est un code interne, jamais affiché. Un événement de la PA inconnu s'affiche en libellé générique, sans code.
function TimelineItem({ event }: { event: InvoiceTransmissionEventDto }) {
  const { t } = useTranslation();
  const detail = isPaEvent(event) ? event.reason : null;
  return (
    <li className="relative">
      <span
        aria-hidden="true"
        className={`absolute -left-[21px] top-1.5 h-2 w-2 rounded-full ${eventMarkerClass(event)}`}
      />
      <p className="break-words text-sm font-semibold text-slate-900">{t(eventLabelKey(event))}</p>
      <time dateTime={event.occurredAt} className="block text-xs font-normal tabular-nums text-slate-500">
        {formatDateTime(event.occurredAt)}
      </time>
      {detail !== null && detail !== "" && (
        <p className="mt-0.5 break-words text-xs font-normal text-slate-600">{detail}</p>
      )}
    </li>
  );
}

function Timeline({ events }: { events: readonly InvoiceTransmissionEventDto[] }) {
  const { t } = useTranslation();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const { visible, hidden } = splitTimeline(events);
  const shown = expanded ? events : visible;

  return (
    <section className="mt-4">
      <h3 className="text-base font-semibold text-slate-900">{t("einvoicing:timeline.title")}</h3>
      <ol id={listId} className="mt-3 flex flex-col gap-4 border-l border-slate-200 pl-4">
        {shown.map((event) => (
          <TimelineItem key={event.id} event={event} />
        ))}
      </ol>
      {hidden.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-2"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((open) => !open)}
        >
          <ChevronDown className={`h-4 w-4 ${expanded ? "rotate-180" : ""}`} />
          {expanded ? t("einvoicing:timeline.hide_earlier") : t("einvoicing:timeline.show_earlier", { count: hidden.length })}
        </Button>
      )}
    </section>
  );
}

// Annonce lecteur d'écran (S6) : un texte sr-only par changement réel de libellé, jamais au premier rendu ni à un
// rafraîchissement sans changement. La référence locale garde le libellé du rendu précédent (aucun toast).
function useStatusAnnouncement(labelKey: string): string {
  const { t } = useTranslation();
  const previousKey = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    if (previousKey.current !== null && previousKey.current !== labelKey) {
      setAnnouncement(t("einvoicing:sr.status_changed", { label: t(labelKey) }));
    }
    previousKey.current = labelKey;
  }, [labelKey, t]);

  return announcement;
}

type CardFlags = Pick<InvoiceActionFlags, "showCreditNote" | "creditNoteEnabled" | "creditNoteDisabledReason">;
type CardInvoice = Pick<
  InvoiceDetailDto,
  "id" | "docType" | "facturxStatus" | "creditNoteId" | "creditNoteNumber" | "commitmentNumber" | "buyerSnapshot"
>;

interface CorrectionActionProps {
  invoice: CardInvoice;
  flags: CardFlags;
  onCorrect: () => void;
}

// « Corriger par un avoir » suit exactement les indicateurs de InvoiceActions (une seule source du droit, D-11) ;
// un avoir déjà créé remplace le bouton par un lien.
function CorrectionAction({ invoice, flags, onCorrect }: CorrectionActionProps) {
  const { t } = useTranslation();
  if (invoice.creditNoteId !== null) {
    return (
      <Link to={`/invoices/${invoice.creditNoteId}`} className={`text-sm ${LINK_CLASS}`}>
        {t("einvoicing:action.view_credit_note", { number: invoice.creditNoteNumber ?? "" })}
      </Link>
    );
  }
  if (!flags.showCreditNote) return null;
  const button = (
    <Button variant="outline" disabled={!flags.creditNoteEnabled} onClick={onCorrect}>
      <FileMinus className="h-4 w-4" />
      {t("einvoicing:action.correct")}
    </Button>
  );
  if (flags.creditNoteEnabled) return button;
  return <DisabledWithReason reason={creditNoteReason(flags.creditNoteDisabledReason)}>{button}</DisabledWithReason>;
}

interface RejectionPanelProps {
  transmission: InvoiceTransmissionDetailDto;
  invoice: CardInvoice;
  flags: CardFlags;
  onCorrect: () => void;
}

// Panneau rouge de rejet ou de refus (S4b). Le motif vient de la PA : enfant texte React, jamais du HTML (T-06-537).
function RejectionPanel({ transmission, invoice, flags, onCorrect }: RejectionPanelProps) {
  const { t } = useTranslation();
  const refused = transmission.status === "REFUSED";
  const isCreditNote = invoice.docType === "CREDIT_NOTE";
  const prefix = refused ? "einvoicing:refused" : "einvoicing:rejected";
  const bodyKey = isCreditNote ? "einvoicing:rejected.body_credit_note" : `${prefix}.body`;

  return (
    <div role="alert" className={PANEL_RED}>
      <p className="font-semibold">{t(`${prefix}.title`)}</p>
      <p className="mt-1">{t(bodyKey)}</p>
      <p className="mt-2">
        <span className="font-semibold">{t("einvoicing:reason.label")}</span>{" "}
        <span className="break-words">{transmission.paReason ?? t("einvoicing:reason.none")}</span>
      </p>
      {!isCreditNote && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <CorrectionAction invoice={invoice} flags={flags} onCorrect={onCorrect} />
        </div>
      )}
    </div>
  );
}

interface FailedPanelProps {
  transmission: InvoiceTransmissionDetailDto;
  invoice: CardInvoice;
  isOwner: boolean;
  onRetry: () => void;
  retryPending: boolean;
}

function FailedPanel({ transmission, invoice, isOwner, onRetry, retryPending }: FailedPanelProps) {
  const { t } = useTranslation();
  const reason = transmission.reasonCode ?? "";
  const bodyKey = FAILED_BODY_KEYS[reason];
  if (bodyKey === undefined) return null;

  const red = RED_FAILURES.has(reason);
  const Icon = red ? AlertCircle : AlertTriangle;
  const fileNotReady = reason === "FILE_NOT_READY" && invoice.facturxStatus !== "DONE";
  const canRetry = isOwner && transmission.canRetry;
  const retryButton = (
    <Button variant="outline" disabled={retryPending || fileNotReady} aria-busy={retryPending} onClick={onRetry}>
      {t("einvoicing:action.retry")}
    </Button>
  );

  return (
    <div role={red ? "alert" : "status"} className={red ? PANEL_RED : PANEL_AMBER}>
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>{t(bodyKey)}</p>
      </div>
      {canRetry && (
        <div className="mt-3">
          {fileNotReady ? (
            <DisabledWithReason reason={t("einvoicing:retry.disabled_file")}>{retryButton}</DisabledWithReason>
          ) : (
            retryButton
          )}
        </div>
      )}
    </div>
  );
}

// Bloc de la notification d'encaissement (S4). L'état vient du serveur. Le panneau rouge est un composant à part :
// son rôle `alert` n'existe qu'au premier rendu, donc à son apparition, jamais à un rafraîchissement de 30 s.
interface CollectionActionProps {
  isOwner: boolean;
  onResend: () => void;
  resendPending: boolean;
}

interface CollectionFailedPanelProps extends CollectionActionProps {
  text: string;
  canResend: boolean;
}

function CollectionFailedPanel({ text, canResend, isOwner, onResend, resendPending }: CollectionFailedPanelProps) {
  const { t } = useTranslation();
  const [firstRender, setFirstRender] = useState(true);
  useEffect(() => setFirstRender(false), []);
  return (
    <div role={firstRender ? "alert" : undefined} className={PANEL_RED}>
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>{text}</p>
      </div>
      {isOwner && canResend && (
        <div className="mt-3">
          <Button variant="outline" disabled={resendPending} aria-busy={resendPending} onClick={onResend}>
            {resendPending ? (
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <RotateCw className="h-4 w-4" aria-hidden="true" />
            )}
            {t("einvoicing:collection.action.retry")}
          </Button>
        </div>
      )}
    </div>
  );
}

interface CollectionBlockProps extends CollectionActionProps {
  collection: InvoiceCollectionDto;
}

function CollectionBlock({ collection, isOwner, onResend, resendPending }: CollectionBlockProps) {
  const { t } = useTranslation();
  const panel = collectionPanel(collection);
  if (panel === null) return null;
  const text = t(panel.key, {
    date: collection.nextAttemptAt !== null ? formatDateTime(collection.nextAttemptAt) : "",
  });
  if (panel.tone === "line") return <p className="mt-3 text-xs text-slate-500">{text}</p>;
  if (panel.tone === "amber") {
    return (
      <div role="status" className={PANEL_AMBER}>
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>{text}</p>
        </div>
      </div>
    );
  }
  return (
    <CollectionFailedPanel
      text={text}
      canResend={collection.canResend}
      isOwner={isOwner}
      onResend={onResend}
      resendPending={resendPending}
    />
  );
}

// Références figées pour le dépôt manuel sur Chorus Pro (D-15) : lecture seule, valeur en mono, « Non renseigné » en gris.
function ChorusReference({ label, value }: { label: string; value: string | null }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd>
        {value !== null ? (
          <span className="block min-w-0 break-all font-mono text-xs text-slate-900">{value}</span>
        ) : (
          <span className="text-xs text-slate-400">{t("einvoicing:public.not_set")}</span>
        )}
      </dd>
    </div>
  );
}

function PublicReferences({ invoice }: { invoice: CardInvoice }) {
  const { t } = useTranslation();
  const commitment = invoice.commitmentNumber !== null && invoice.commitmentNumber !== "" ? invoice.commitmentNumber : null;
  return (
    <dl className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
      <ChorusReference label={t("einvoicing:public.service_code")} value={buyerChorusRefs(invoice.buyerSnapshot).serviceCode} />
      <ChorusReference label={t("einvoicing:public.commitment")} value={commitment} />
    </dl>
  );
}

function BlockedPanel({ isOwner }: { isOwner: boolean }) {
  const { t } = useTranslation();
  return (
    <div role="status" className={PANEL_AMBER}>
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>
          {isOwner ? t("einvoicing:blocked.body_owner") : t("einvoicing:blocked.body_member")}
          {isOwner && (
            <>
              {" "}
              <Link to={SETTINGS_PATH} className={LINK_CLASS}>
                {t("einvoicing:blocked.link")}
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

export interface TransmissionCardViewProps {
  transmission: InvoiceTransmissionDetailDto;
  invoice: CardInvoice;
  flags: CardFlags;
  isOwner: boolean;
  onCorrect: () => void;
  onRetry: () => void;
  retryPending: boolean;
  onResendCollection: () => void;
  resendCollectionPending: boolean;
}

export function TransmissionCardView({
  transmission,
  invoice,
  flags,
  isOwner,
  onCorrect,
  onRetry,
  retryPending,
  onResendCollection,
  resendCollectionPending,
}: TransmissionCardViewProps) {
  const { t } = useTranslation();
  const badge = transmissionBadge(transmission);
  const { status } = transmission;
  const announcement = useStatusAnnouncement(badge.labelKey);
  // PENDING sain, SUBMITTING et SUBMITTED : le statut va encore changer tout seul (S4a).
  const updating =
    (status === "PENDING" && !transmission.connectionBlocked) || status === "SUBMITTING" || status === "SUBMITTED";
  const notApplicableKey = status === "NOT_APPLICABLE" ? NOT_APPLICABLE_KEYS[transmission.reasonCode ?? ""] : undefined;

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-slate-900">{t("einvoicing:card.title")}</h2>
        <div aria-live="polite" aria-atomic="true">
          <Badge className={`${TRANSMISSION_HUE_CLASS[badge.hue]} whitespace-nowrap`}>{t(badge.labelKey)}</Badge>
          {announcement !== "" && <span className="sr-only">{announcement}</span>}
        </div>
      </div>

      {transmission.frozenSha256 !== null && <FrozenLine hash={transmission.frozenSha256} />}

      {updating && <p className="mt-3 text-xs text-slate-500">{t("einvoicing:card.updating")}</p>}

      {status === "DEPOSITED" && (
        <div className="mt-3 flex flex-col gap-1 text-xs text-slate-500">
          {transmission.lastEventAt !== null && (
            <p>{t("einvoicing:card.last_event", { date: formatDateTime(transmission.lastEventAt) })}</p>
          )}
          {transmission.lifecycleCode === "212" && <p>{t("einvoicing:lifecycle.collected_note")}</p>}
        </div>
      )}

      {transmission.collection !== null && (
        <CollectionBlock
          collection={transmission.collection}
          isOwner={isOwner}
          onResend={onResendCollection}
          resendPending={resendCollectionPending}
        />
      )}

      {notApplicableKey !== undefined && <p className="mt-3 text-sm text-slate-600">{t(notApplicableKey)}</p>}

      {status === "NOT_APPLICABLE" && transmission.reasonCode === "PUBLIC_ENTITY" && <PublicReferences invoice={invoice} />}

      {status === "NOT_APPLICABLE" && transmission.reasonCode === "PUBLIC_ENTITY" && (
        <p className="mt-3 text-sm">
          <a
            href={CHORUS_PRO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex items-center gap-1 ${LINK_CLASS}`}
          >
            {t("einvoicing:public.link")}
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </p>
      )}

      {status === "PENDING" && transmission.connectionBlocked && <BlockedPanel isOwner={isOwner} />}

      {(status === "REJECTED" || status === "REFUSED") && (
        <RejectionPanel transmission={transmission} invoice={invoice} flags={flags} onCorrect={onCorrect} />
      )}

      {status === "FAILED" && (
        <FailedPanel
          transmission={transmission}
          invoice={invoice}
          isOwner={isOwner}
          onRetry={onRetry}
          retryPending={retryPending}
        />
      )}

      {status !== "NOT_APPLICABLE" && transmission.events.length > 0 && <Timeline events={transmission.events} />}
    </section>
  );
}

export interface TransmissionCardProps {
  invoice: InvoiceDetailDto;
  flags: InvoiceActionFlags;
  isOwner: boolean;
  client: ClientOrgDto | null;
}

export function TransmissionCard({ invoice, flags, isOwner, client }: TransmissionCardProps) {
  const { t } = useTranslation();
  const [creditNoteOpen, setCreditNoteOpen] = useState(false);
  const isDraft = invoice.status === "DRAFT";
  const { data } = useInvoiceTransmission(invoice.id, !isDraft);
  const retry = useRetryTransmission(invoice.id);
  const resendCollection = useResendCollection(invoice.id);
  const transmission = data?.transmission ?? null;

  if (isDraft || transmission === null) return null;

  const onRetry = () =>
    retry.mutate(transmission.id, {
      onSuccess: () => toast.success(t("einvoicing:toast.retry_ok")),
      onError: () => toast.error(t("einvoicing:toast.retry_error")),
    });

  const onResendCollection = () =>
    resendCollection.mutate(transmission.id, {
      onSuccess: () => toast.success(t("einvoicing:collection.toast.retry_ok")),
      onError: () => toast.error(t("einvoicing:collection.toast.retry_error")),
    });

  return (
    <>
      <TransmissionCardView
        transmission={transmission}
        invoice={invoice}
        flags={flags}
        isOwner={isOwner}
        onCorrect={() => setCreditNoteOpen(true)}
        onRetry={onRetry}
        retryPending={retry.isPending}
        onResendCollection={onResendCollection}
        resendCollectionPending={resendCollection.isPending}
      />
      {flags.creditNoteEnabled && (
        <CreditNoteDialog
          invoice={invoice}
          open={creditNoteOpen}
          onOpenChange={setCreditNoteOpen}
          renderLegalMissing={(missing) => <LegalMissingList missing={missing} isOwner={isOwner} client={client} />}
        />
      )}
    </>
  );
}
