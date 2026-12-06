import type {
  InvoicePaymentMethod,
  RefundChannel,
  RefundDto,
  RefundEventDto,
  RefundEventKind,
  RefundPlanDto,
  RefundStatus,
} from "@nolvi/shared";

// Fonctions pures d'affichage du remboursement d'un avoir (02-UI-SPEC S2, D-11, D-12, D-20).
// Le serveur reste l'autorité : on lit le DTO, on ne recalcule ni statut, ni motif de blocage, ni droit d'agir.
// Aucun `t()` à la portée du module : les tables rendent des clés `refund:...` littérales, résolues à l'appel.

// Teinte d'une pastille : mêmes noms que les teintes de transmission (la page fait la correspondance avec les classes).
export type RefundTone = "neutral" | "progress" | "success" | "attention" | "failure";

export interface RefundBadge {
  labelKey: string;
  tone: RefundTone;
}

const REFETCH_INTERVAL_MS = 30_000; // le blocage et l'envoi se lèvent seuls (webhook, cron) : 30 s suffit
const TIMELINE_CAP = 5;

const IN_PROGRESS_BADGE: RefundBadge = { labelKey: "refund:card.badge.in_progress", tone: "progress" };

const BADGES: Record<RefundStatus, RefundBadge> = {
  QUEUED: IN_PROGRESS_BADGE,
  SUBMITTING: IN_PROGRESS_BADGE,
  PENDING: IN_PROGRESS_BADGE,
  SUCCEEDED: { labelKey: "refund:card.badge.succeeded", tone: "success" },
  FAILED: { labelKey: "refund:card.badge.failed", tone: "failure" },
  BLOCKED: { labelKey: "refund:card.badge.blocked", tone: "attention" },
  MANUAL_REQUIRED: { labelKey: "refund:card.badge.manual_required", tone: "attention" },
  MANUAL_DONE: { labelKey: "refund:card.badge.manual_done", tone: "success" },
  NOT_REQUIRED: { labelKey: "refund:card.badge.not_required", tone: "neutral" },
};

// Table fermée statut vers pastille : neuf statuts, sept libellés. La couleur n'est jamais seule.
export function refundBadge(dto: Pick<RefundDto, "status">): RefundBadge {
  return BADGES[dto.status];
}

// Statuts qui vont encore changer tout seuls : un blocage se lève par webhook ou par cron (D-16, D-17).
export function isPolling(status: RefundStatus | null | undefined): boolean {
  return status === "QUEUED" || status === "SUBMITTING" || status === "PENDING" || status === "BLOCKED";
}

export function refundRefetchIntervalMs(status: RefundStatus | null | undefined): number | false {
  return isPolling(status) ? REFETCH_INTERVAL_MS : false;
}

export function refundFactsKey(channel: RefundChannel | null): string {
  if (channel === "CARD") return "refund:card.facts_card";
  if (channel === "SEPA_DEBIT") return "refund:card.facts_sepa";
  return "refund:card.facts_generic";
}

type BodyInput = Pick<RefundDto, "status" | "blockReason" | "failureCode" | "channel">;

function failedBodyKey(dto: BodyInput): string {
  switch (dto.failureCode) {
    case "LATE_FAILURE":
      return dto.channel === "SEPA_DEBIT" ? "refund:card.failed_late_sepa" : "refund:card.failed_late_generic";
    case "BANK_DECLINED":
      return "refund:card.failed_bank_declined";
    case "INSUFFICIENT_BALANCE":
      return "refund:card.failed_insufficient_balance";
    case "ALREADY_REFUNDED":
      return "refund:card.failed_already_refunded";
    default:
      // INVALID_REQUEST, REQUIRES_ACTION, RETRIES_EXHAUSTED, CANCELED, UNKNOWN, null : jamais le message Stripe.
      return "refund:card.failed_generic";
  }
}

function blockedBodyKey(dto: BodyInput): string {
  switch (dto.blockReason) {
    case "DISPUTE_OPEN":
      return "refund:card.blocked_dispute_open";
    case "DISPUTE_LOST":
      return "refund:card.blocked_dispute_lost";
    case "PAYMENT_UNSETTLED":
      return "refund:card.blocked_unsettled";
    default:
      // Blocage sans motif : le serveur n'en écrit pas, le texte neutre n'affirme ni litige ni prélèvement.
      return "refund:card.in_progress";
  }
}

function manualRequiredBodyKey(dto: BodyInput): string {
  switch (dto.failureCode) {
    case "REFUND_WINDOW":
      return "refund:card.manual_window";
    case "MULTIPLE_PAYMENTS":
      return "refund:card.manual_multiple";
    case "UNKNOWN":
      // Dernier recours de 02-04 : l'intention de remboursement n'a pas pu être écrite, rien n'a été payé hors Stripe.
      return "refund:card.manual_fallback";
    default:
      return "refund:card.manual_required";
  }
}

// Clé du texte principal de la carte : statut, motif de blocage, code d'échec et canal vers une clé littérale.
export function refundBodyKey(dto: BodyInput): string {
  switch (dto.status) {
    case "QUEUED":
    case "SUBMITTING":
    case "PENDING":
      return "refund:card.in_progress";
    case "SUCCEEDED":
      return "refund:card.succeeded";
    case "FAILED":
      return failedBodyKey(dto);
    case "BLOCKED":
      return blockedBodyKey(dto);
    case "MANUAL_REQUIRED":
      return manualRequiredBodyKey(dto);
    case "MANUAL_DONE":
      return "refund:card.manual_done";
    case "NOT_REQUIRED":
      return "refund:card.not_required";
  }
}

// Phrase ajoutée au texte « en cours » d'un remboursement SEPA (il peut échouer après avoir été accepté).
export function refundSepaNoticeKey(dto: Pick<RefundDto, "status" | "channel">): string | null {
  const inProgress = dto.status === "QUEUED" || dto.status === "SUBMITTING" || dto.status === "PENDING";
  return inProgress && dto.channel === "SEPA_DEBIT" ? "refund:card.in_progress_sepa" : null;
}

export type RefundPanelTone = "red" | "amber" | "slate";

// Rouge pour l'échec, ambre pour ce qui demande une attention (blocage, à faire à la main), gris sinon.
export function refundPanelTone(status: RefundStatus): RefundPanelTone {
  if (status === "FAILED") return "red";
  if (status === "BLOCKED" || status === "MANUAL_REQUIRED") return "amber";
  return "slate";
}

export interface RefundActionState {
  showRetry: boolean;
  showMarkManual: boolean;
  showOwnerOnly: boolean;
  showWait: boolean;
}

// Les boutons suivent les drapeaux du serveur ET le rôle ; un membre voit la ligne « propriétaire seul » quand une
// action existerait ; l'owner voit la ligne d'attente tant que le remboursement suit son cours (le serveur répond 409).
export function refundActionState(
  dto: Pick<RefundDto, "status" | "canRetry" | "canMarkManual">,
  isOwner: boolean,
): RefundActionState {
  return {
    showRetry: isOwner && dto.canRetry,
    showMarkManual: isOwner && dto.canMarkManual,
    showOwnerOnly: !isOwner && (dto.canRetry || dto.canMarkManual),
    showWait: isOwner && (dto.status === "QUEUED" || dto.status === "SUBMITTING" || dto.status === "PENDING"),
  };
}

const METHOD_KEYS: Record<InvoicePaymentMethod, string> = {
  TRANSFER: "refund:mark.method.transfer",
  CHECK: "refund:mark.method.check",
  OTHER: "refund:mark.method.other",
};

export function refundMethodKey(method: InvoicePaymentMethod): string {
  return METHOD_KEYS[method];
}

const EVENT_KEYS: Record<RefundEventKind, string> = {
  CREATED: "refund:event.CREATED",
  SUBMITTED: "refund:event.SUBMITTED",
  PENDING: "refund:event.PENDING",
  SUCCEEDED: "refund:event.SUCCEEDED",
  FAILED: "refund:event.FAILED",
  BLOCKED: "refund:event.BLOCKED",
  RESUMED: "refund:event.RESUMED",
  NOT_REQUIRED: "refund:event.NOT_REQUIRED",
  RETRIED: "refund:event.RETRIED",
  MANUAL_MARKED: "refund:event.MANUAL_MARKED",
  DISPUTE_NOTED: "refund:event.DISPUTE_NOTED",
  STRIPE_CANCELED: "refund:event.STRIPE_CANCELED",
};

export function refundEventKey(kind: RefundEventKind): string {
  return EVENT_KEYS[kind];
}

// Marqueur de l'historique : vert pour une issue réussie, rouge pour un échec, ambre pour un blocage, gris sinon.
export function refundEventTone(kind: RefundEventKind): RefundTone {
  switch (kind) {
    case "SUCCEEDED":
    case "MANUAL_MARKED":
      return "success";
    case "FAILED":
      return "failure";
    case "BLOCKED":
    case "DISPUTE_NOTED":
      return "attention";
    default:
      return "neutral";
  }
}

// L'historique n'apparaît que s'il y a au moins un événement au-delà de la création.
export function hasRefundHistory(events: readonly Pick<RefundEventDto, "kind">[]): boolean {
  return events.some((event) => event.kind !== "CREATED");
}

export function splitTimeline<T>(events: readonly T[], cap: number = TIMELINE_CAP): { visible: T[]; hidden: T[] } {
  return { visible: events.slice(0, cap), hidden: events.slice(cap) };
}

export interface RefundPlanNotice {
  key: "refund:plan.stripe" | "refund:plan.manual";
  showGap: boolean;
}

// Avis de la fenêtre de création d'avoir (D-01) : rien pour NONE ni sans plan, une phrase pour STRIPE ou MANUAL.
export function refundPlanNotice(plan: Pick<RefundPlanDto, "kind" | "amountDiffers"> | null | undefined): RefundPlanNotice | null {
  if (plan === null || plan === undefined || plan.kind === "NONE") return null;
  return { key: plan.kind === "STRIPE" ? "refund:plan.stripe" : "refund:plan.manual", showGap: plan.amountDiffers };
}
