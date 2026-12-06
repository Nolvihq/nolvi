import { RefundFailureCode, RefundStatus } from "@nolvi/shared";
import type { StripeRefundLike } from "@nolvi/payments";

// Machine d'état du remboursement : fonctions pures, sans E/S. Les événements Stripe ne sont que des déclencheurs
// (ils arrivent dans le désordre) : le statut cible se dérive TOUJOURS de l'objet Refund relu, jamais d'un type d'événement.

// Transitions autorisées (table de 02-RESEARCH, C1 réglé par 02-01 checkpoint 3). Chaque écriture réelle est un
// updateMany gardé par le statut de départ ; cette table dit seulement ce qui est légal.
export const REFUND_TRANSITIONS: Readonly<Record<RefundStatus, readonly RefundStatus[]>> = {
  [RefundStatus.QUEUED]: [RefundStatus.SUBMITTING, RefundStatus.BLOCKED, RefundStatus.NOT_REQUIRED],
  [RefundStatus.BLOCKED]: [
    RefundStatus.SUBMITTING,
    RefundStatus.BLOCKED,
    RefundStatus.NOT_REQUIRED,
    RefundStatus.MANUAL_DONE,
  ],
  [RefundStatus.SUBMITTING]: [
    RefundStatus.QUEUED,
    RefundStatus.PENDING,
    RefundStatus.SUCCEEDED,
    RefundStatus.FAILED,
    RefundStatus.BLOCKED,
    RefundStatus.NOT_REQUIRED,
  ],
  [RefundStatus.PENDING]: [RefundStatus.SUCCEEDED, RefundStatus.FAILED, RefundStatus.NOT_REQUIRED],
  // C1 : seul retour possible depuis SUCCEEDED, le retour bancaire tardif.
  [RefundStatus.SUCCEEDED]: [RefundStatus.FAILED],
  // PENDING et SUCCEEDED : adoption d'un remboursement Stripe retrouvé par list-and-match (plan 02-08).
  [RefundStatus.FAILED]: [RefundStatus.QUEUED, RefundStatus.MANUAL_DONE, RefundStatus.PENDING, RefundStatus.SUCCEEDED],
  [RefundStatus.MANUAL_REQUIRED]: [RefundStatus.MANUAL_DONE],
  // Paiement finalement encaissé : la ligne repart en file (plan 02-07).
  [RefundStatus.NOT_REQUIRED]: [RefundStatus.QUEUED],
  [RefundStatus.MANUAL_DONE]: [],
};

export function canTransition(from: RefundStatus, to: RefundStatus): boolean {
  return REFUND_TRANSITIONS[from].includes(to);
}

// failure_reason Stripe vers le code borné (D-12). Toute raison absente ou hors liste donne UNKNOWN.
export function mapFailureReason(reason: string | null | undefined): RefundFailureCode {
  switch (reason) {
    case "insufficient_funds":
      return RefundFailureCode.INSUFFICIENT_BALANCE;
    case "declined":
    case "expired_or_canceled_card":
    case "lost_or_stolen_card":
      return RefundFailureCode.BANK_DECLINED;
    default:
      return RefundFailureCode.UNKNOWN;
  }
}

export interface MappedRefund {
  status: RefundStatus;
  failureCode: RefundFailureCode | null;
}

// Table « statut Stripe vers statut de ligne » de 02-RESEARCH. `canceled` veut dire deux choses opposées :
// débit SEPA échoué (Stripe annule le remboursement, l'argent n'a jamais été encaissé) ou annulation manuelle
// au tableau de bord alors que le client a payé. Le statut du PaymentIntent tranche.
export function mapStripeRefund(
  refund: Pick<StripeRefundLike, "status" | "failure_reason">,
  ctx: { previous: RefundStatus; paymentIntentStatus?: string | null },
): MappedRefund {
  switch (refund.status) {
    case "pending":
      return { status: RefundStatus.PENDING, failureCode: null };
    case "succeeded":
      return { status: RefundStatus.SUCCEEDED, failureCode: null };
    case "failed":
      return {
        status: RefundStatus.FAILED,
        // C1 : un échec sur une ligne déjà SUCCEEDED est un retour bancaire tardif.
        failureCode:
          ctx.previous === RefundStatus.SUCCEEDED
            ? RefundFailureCode.LATE_FAILURE
            : mapFailureReason(refund.failure_reason),
      };
    case "canceled":
      return ctx.paymentIntentStatus === "succeeded"
        ? { status: RefundStatus.FAILED, failureCode: RefundFailureCode.CANCELED }
        : { status: RefundStatus.NOT_REQUIRED, failureCode: null };
    case "requires_action":
      return { status: RefundStatus.FAILED, failureCode: RefundFailureCode.REQUIRES_ACTION };
    default:
      // Statut null ou inconnu : on reste PENDING et on continue d'interroger, jamais d'exception.
      return { status: RefundStatus.PENDING, failureCode: null };
  }
}

// Un remboursement Stripe échoué ou annulé est de l'historique : un nouvel essai après un échec tardif ne
// doit jamais le ré-adopter (C1). Utilisé par tout list-and-match et par l'adoption depuis le webhook.
export function isLiveStripeRefund(refund: Pick<StripeRefundLike, "status">): boolean {
  return refund.status !== "failed" && refund.status !== "canceled";
}

// Relance par l'owner (D-18) : une ligne FAILED, sauf si Stripe a répondu que le paiement est déjà remboursé
// (ALREADY_REFUNDED : un nouvel envoi ne peut que refuser, et masquerait l'argent déjà rendu). Partagée par la lecture
// (canRetry) et par l'action, pour que le bouton et la route disent la même chose.
export function isRetryableFailure(status: RefundStatus, failureCode: RefundFailureCode | null): boolean {
  return status === RefundStatus.FAILED && failureCode !== RefundFailureCode.ALREADY_REFUNDED;
}
