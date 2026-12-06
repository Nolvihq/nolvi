import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, AlertTriangle, ChevronDown, Info, Loader2, RotateCw } from "lucide-react";
import type { RefundDto, RefundEventDto } from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { toast } from "@/shared/ui/sonner";
import { formatDate, formatDateTime } from "@/shared/lib/format";
import { formatEur } from "@/shared/lib/format-eur";
import { useStatusAnnouncement } from "@/shared/lib/use-status-announcement";
import { TRANSMISSION_HUE_CLASS, TRANSMISSION_MARKER_CLASS } from "@/entities/einvoicing/transmission-model";
import { useCreditNoteRefund, useRetryRefund } from "@/entities/refund/api";
import { MarkRefundedDialog } from "@/features/refund-mark-manual/ui/mark-refunded-dialog";
import {
  isPolling,
  refundActionState,
  refundBadge,
  hasRefundHistory,
  refundBodyKey,
  refundEventKey,
  refundEventTone,
  refundFactsKey,
  refundMethodKey,
  refundPanelTone,
  refundSepaNoticeKey,
  splitTimeline,
  type RefundPanelTone,
} from "@/entities/refund/model";

// Carte « Remboursement » de la fiche d'un avoir (02-UI-SPEC S2, RFD-02, RFD-05, D-20). Le web met en forme ce que
// l'API renvoie : il ne calcule ni statut, ni motif de blocage, ni montant, ni droit d'agir (`canRetry` et
// `canMarkManual` viennent du serveur). Aucun identifiant ni message Stripe n'est jamais affiché (D-12). L'avoir
// reste émis et valide : le badge de l'avoir n'est jamais touché ici.

const CENTS_PER_EUR = 100;
const HISTORY_CAP = 5;
const HTTP_CONFLICT = 409;
const PANEL_BASE = "mt-3 rounded-md border p-3 text-sm";
const PANEL_CLASS: Record<RefundPanelTone, string> = {
  red: `${PANEL_BASE} border-red-200 bg-red-50 text-red-700`,
  amber: `${PANEL_BASE} border-amber-300 bg-amber-50 text-amber-700`,
  slate: `${PANEL_BASE} border-slate-200 bg-slate-50 text-slate-600`,
};
const PANEL_ICON: Record<RefundPanelTone, typeof Info> = { red: AlertCircle, amber: AlertTriangle, slate: Info };

// Date citée dans le texte du panneau : réussite, échec tardif ou jour saisi par l'owner (AAAA-MM-JJ à minuit UTC).
function panelDate(refund: RefundDto): string {
  if (refund.status === "SUCCEEDED") return formatDate(refund.succeededAt);
  if (refund.status === "MANUAL_DONE") return formatDate(refund.manual?.date ?? null);
  return formatDate(refund.failedAt);
}

interface PanelProps {
  tone: RefundPanelTone;
  children: ReactNode;
}

// Le panneau rouge n'a role=alert qu'au premier rendu, donc à son apparition, jamais à un rafraîchissement de 30 s.
function Panel({ tone, children }: PanelProps) {
  const [firstRender, setFirstRender] = useState(true);
  useEffect(() => setFirstRender(false), []);
  const Icon = PANEL_ICON[tone];
  const role = tone === "red" ? (firstRender ? "alert" : undefined) : "status";
  return (
    <div role={role} className={PANEL_CLASS[tone]}>
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 break-words">{children}</div>
      </div>
    </div>
  );
}

function RefundPanel({ refund }: { refund: RefundDto }) {
  const { t } = useTranslation();
  const sepaNoticeKey = refundSepaNoticeKey(refund);
  const method = refund.manual !== null ? t(refundMethodKey(refund.manual.method)) : "";
  const note = refund.manual?.note ?? null;
  return (
    <Panel tone={refundPanelTone(refund.status)}>
      <p>
        {t(refundBodyKey(refund), {
          amount: formatEur(refund.amountCents / CENTS_PER_EUR),
          date: panelDate(refund),
          method,
        })}
      </p>
      {sepaNoticeKey !== null && <p className="mt-1">{t(sepaNoticeKey)}</p>}
      {refund.status === "MANUAL_DONE" && note !== null && note !== "" && (
        <p className="mt-1 break-words">{t("refund:card.manual_note", { note })}</p>
      )}
    </Panel>
  );
}

// Historique (S2, D-12) : du plus récent au plus ancien (ordre du serveur), cinq événements puis dépliage. Libellé
// fixe par nature d'événement, aucun détail : ni code, ni message Stripe, ni nom d'utilisateur.
function HistoryItem({ event }: { event: RefundEventDto }) {
  const { t } = useTranslation();
  return (
    <li className="relative">
      <span
        aria-hidden="true"
        className={`absolute -left-[21px] top-1.5 h-2 w-2 rounded-full ${TRANSMISSION_MARKER_CLASS[refundEventTone(event.kind)]}`}
      />
      <p className="break-words text-sm font-semibold text-slate-900">{t(refundEventKey(event.kind))}</p>
      <time dateTime={event.occurredAt} className="block text-xs font-normal tabular-nums text-slate-500">
        {formatDateTime(event.occurredAt)}
      </time>
    </li>
  );
}

function History({ events }: { events: readonly RefundEventDto[] }) {
  const { t } = useTranslation();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const { visible, hidden } = splitTimeline(events, HISTORY_CAP);
  const shown = expanded ? events : visible;

  return (
    <section className="mt-4">
      <h3 className="text-base font-semibold text-slate-900">{t("refund:history.title")}</h3>
      <ol id={listId} className="mt-3 flex flex-col gap-4 border-l border-slate-200 pl-4">
        {shown.map((event, index) => (
          <HistoryItem key={`${event.occurredAt}-${event.kind}-${index}`} event={event} />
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
          <ChevronDown className={`h-4 w-4 ${expanded ? "rotate-180" : ""}`} aria-hidden="true" />
          {expanded ? t("refund:history.hide") : t("refund:history.show_more", { count: hidden.length })}
        </Button>
      )}
    </section>
  );
}

export interface RefundCardViewProps {
  refund: RefundDto;
  creditNoteNumber: string;
  isOwner: boolean;
  onRetry: () => void;
  retryPending: boolean;
  // Absent : le bouton n'est pas rendu. Le conteneur le fournit pour ouvrir MarkRefundedDialog.
  onMarkManual?: () => void;
}

export function RefundCardView({ refund, creditNoteNumber, isOwner, onRetry, retryPending, onMarkManual }: RefundCardViewProps) {
  const { t } = useTranslation();
  const badge = refundBadge(refund);
  const badgeLabel = t(badge.labelKey);
  const announcement = useStatusAnnouncement(badgeLabel, (label) => t("refund:sr.status_changed", { label }));
  const actions = refundActionState(refund, isOwner);
  const showMarkManual = actions.showMarkManual && onMarkManual !== undefined;

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-slate-900">{t("refund:card.title")}</h2>
        <div aria-live="polite" aria-atomic="true">
          <Badge className={`${TRANSMISSION_HUE_CLASS[badge.tone]} whitespace-nowrap`}>{badgeLabel}</Badge>
          {announcement !== "" && <span className="sr-only">{announcement}</span>}
        </div>
      </div>

      <p className="mt-1 text-xs text-slate-500">{t("refund:card.reassurance", { number: creditNoteNumber })}</p>

      <p className="mt-3 min-w-0 break-words text-sm text-slate-700">
        {t(refundFactsKey(refund.channel), {
          amount: formatEur(refund.amountCents / CENTS_PER_EUR),
          date: formatDateTime(refund.createdAt),
        })}
      </p>

      {isPolling(refund.status) && <p className="mt-3 text-xs text-slate-500">{t("refund:card.polling")}</p>}

      <RefundPanel refund={refund} />

      {(actions.showRetry || showMarkManual) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {actions.showRetry && (
            <Button variant="outline" disabled={retryPending} aria-busy={retryPending} onClick={onRetry}>
              {retryPending ? (
                <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <RotateCw className="h-4 w-4" aria-hidden="true" />
              )}
              {t("refund:action.retry")}
            </Button>
          )}
          {showMarkManual && (
            <Button variant="outline" onClick={onMarkManual}>
              {t("refund:action.mark_manual")}
            </Button>
          )}
        </div>
      )}

      {actions.showOwnerOnly && <p className="mt-3 text-xs text-slate-500">{t("refund:card.owner_only")}</p>}
      {actions.showWait && <p className="mt-3 text-xs text-slate-500">{t("refund:card.wait")}</p>}

      {hasRefundHistory(refund.events) && <History events={refund.events} />}
    </section>
  );
}

export interface RefundCardProps {
  creditNoteId: string;
  creditNoteNumber: string;
  creditNoteIssuedAt: string | null;
  enabled: boolean;
  isOwner: boolean;
}

// Conteneur : squelette au premier chargement, rien en cas d'erreur (la fiche de l'avoir reste utilisable) et rien
// sans remboursement (avoir antérieur à la phase ou sans net à rembourser, D-04).
export function RefundCard({ creditNoteId, creditNoteNumber, creditNoteIssuedAt, enabled, isOwner }: RefundCardProps) {
  const { t } = useTranslation();
  const [markOpen, setMarkOpen] = useState(false);
  const { data, isLoading, isError } = useCreditNoteRefund(creditNoteId, enabled);
  const retry = useRetryRefund(creditNoteId);

  if (!enabled || isError) return null;
  if (isLoading) return <Skeleton className="mb-6 h-24 w-full" />;
  const refund = data?.refund ?? null;
  if (refund === null) return null;

  // 409 : le remboursement a bougé entre-temps (la carte est relue par le hook). Texte fixe, jamais celui de l'API.
  const onRetry = () =>
    retry.mutate(undefined, {
      onSuccess: () => toast.success(t("refund:toast.retry_ok")),
      onError: (error) =>
        toast.error(
          error instanceof ApiError && error.status === HTTP_CONFLICT ? t("refund:toast.conflict") : t("refund:toast.retry_error"),
        ),
    });

  return (
    <>
      <RefundCardView
        refund={refund}
        creditNoteNumber={creditNoteNumber}
        isOwner={isOwner}
        onRetry={onRetry}
        retryPending={retry.isPending}
        onMarkManual={() => setMarkOpen(true)}
      />
      {/* Monté tant que l'owner est là, sans suivre canMarkManual : la relecture de fin de mutation le passe à faux
          avant les rappels de `mutate`, un démontage ici supprimerait le toast de succès. */}
      {isOwner && (
        <MarkRefundedDialog
          refund={refund}
          creditNoteNumber={creditNoteNumber}
          creditNoteIssuedAt={creditNoteIssuedAt}
          open={markOpen}
          onOpenChange={setMarkOpen}
        />
      )}
    </>
  );
}
