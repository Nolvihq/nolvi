import { isPayablePaymentIntent } from "@nolvi/payments";
import { RefundBlockReason, RefundChannel } from "@nolvi/shared";

// Décision de pré-vol d'un remboursement (RFD-03, D-16, D-17, A-05, C3 ; réglée par 02-01 checkpoint 2) : fonctions pures,
// sans E/S. Le service d'envoi relit le PaymentIntent et ses litiges chez Stripe juste avant chaque refunds.create, puis
// applique la décision rendue ici. Rien n'est lu de la base ni du corps d'un webhook.

// Ce que la décision lit du PaymentIntent relu (sous-ensemble du retour de paymentIntents.retrieve avec expand).
export interface PreflightIntent {
  status?: string;
  latest_charge?: string | { payment_method_details?: { type?: string } | null } | null;
}

export type PreflightDecision =
  | { kind: "proceed"; channel: RefundChannel }
  | { kind: "block"; reason: RefundBlockReason }
  | { kind: "cancel-and-close" }
  | { kind: "not-required" };

// C3 : seuls ces deux statuts de litige arrêtent l'envoi. `lost` a sa propre issue (aucune reprise automatique) ;
// `won`, `prevented` et les demandes d'information (warning_needs_response, warning_under_review, warning_closed)
// laissent le remboursement partir.
const OPEN_DISPUTE_STATUSES: ReadonlySet<string> = new Set(["needs_response", "under_review"]);
const LOST_DISPUTE_STATUS = "lost";

// Canal du paiement d'origine : sert à la carte du web pour formuler le délai SEPA. Un identifiant de charge non
// développé ou un type inconnu donne OTHER.
export function channelOf(latestCharge: PreflightIntent["latest_charge"]): RefundChannel {
  if (latestCharge == null || typeof latestCharge === "string") return RefundChannel.OTHER;
  switch (latestCharge.payment_method_details?.type) {
    case "card":
      return RefundChannel.CARD;
    case "sepa_debit":
      return RefundChannel.SEPA_DEBIT;
    default:
      return RefundChannel.OTHER;
  }
}

export function decidePreflight(intent: PreflightIntent, disputes: readonly { status: string }[]): PreflightDecision {
  const { status } = intent;
  if (status === "canceled") return { kind: "not-required" };
  // D-16 : débit SEPA non réglé (processing), statut absent ou statut inconnu : l'argent n'est pas encore acquis.
  if (status === undefined || status === "processing") return { kind: "block", reason: RefundBlockReason.PAYMENT_UNSETTLED };
  // Redevenu payable (le débit a échoué) : il n'y a rien à rembourser, on annule le PaymentIntent puis on clôt.
  if (isPayablePaymentIntent({ status })) return { kind: "cancel-and-close" };
  if (status !== "succeeded") return { kind: "block", reason: RefundBlockReason.PAYMENT_UNSETTLED };

  if (disputes.some((dispute) => dispute.status === LOST_DISPUTE_STATUS)) {
    return { kind: "block", reason: RefundBlockReason.DISPUTE_LOST };
  }
  if (disputes.some((dispute) => OPEN_DISPUTE_STATUSES.has(dispute.status))) {
    return { kind: "block", reason: RefundBlockReason.DISPUTE_OPEN };
  }
  return { kind: "proceed", channel: channelOf(intent.latest_charge) };
}
