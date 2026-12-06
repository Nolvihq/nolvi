import { InvoiceStatus } from "@nolvi/shared";
import { REFUND_WINDOW_DAYS } from "./refund-backoff";

// Décision pure « d'où vient l'argent à rembourser » pour un avoir (v1.4 phase 2, D-06 à D-09, A5, C2). Aucune E/S, aucun
// Prisma, aucun Nest : le crochet d'avoir (02-03) et le dialogue de confirmation (02-06) partagent cette seule règle.

export type RefundSource =
  | { kind: "STRIPE"; paymentId: string; amountCents: number }
  | { kind: "MANUAL"; amountCents: number; code: "REFUND_WINDOW" | "MULTIPLE_PAYMENTS" | null }
  | { kind: "NONE" };

interface SourcePayment {
  id: string;
  amountCents: number;
  paidAt: Date | null;
}

export interface RefundSourceInput {
  originalStatus: InvoiceStatus;
  // Payment de l'acompte quand l'original est une facture d'acompte (depositPaymentId), sinon null (D-07).
  depositPayment: (SourcePayment & { status: string }) | null;
  // Payments PAID rattachés à l'original par invoiceId : le règlement net d'une facture finale (D-06).
  paidPayments: readonly SourcePayment[];
  // Valeur absolue du TTC de l'avoir, en centimes : un avoir porte un total négatif.
  creditNoteTtcCents: number;
  now: Date;
}

const MS_PER_DAY = 86_400_000;

// Au-delà de 170 jours Stripe n'accepte plus le remboursement (limite de 180 jours). Une date inconnue compte comme dans
// la fenêtre : le rejet éventuel de Stripe sera classé à l'envoi.
function isOutsideRefundWindow(paidAt: Date | null, now: Date): boolean {
  return paidAt != null && now.getTime() - paidAt.getTime() > REFUND_WINDOW_DAYS * MS_PER_DAY;
}

// D-08 : le montant remboursé est le montant encaissé en entier, lu sur le Payment.
function fromPayment(payment: SourcePayment, now: Date): RefundSource {
  return isOutsideRefundWindow(payment.paidAt, now)
    ? { kind: "MANUAL", amountCents: payment.amountCents, code: "REFUND_WINDOW" }
    : { kind: "STRIPE", paymentId: payment.id, amountCents: payment.amountCents };
}

export function chooseRefundSource(input: RefundSourceInput): RefundSource {
  const { originalStatus, depositPayment, paidPayments, creditNoteTtcCents, now } = input;
  // Avoir net nul : rien à rendre.
  if (creditNoteTtcCents <= 0) return { kind: "NONE" };
  // D-07 : l'avoir d'une facture d'acompte rembourse le Payment de l'acompte.
  if (depositPayment != null && depositPayment.status === "PAID") return fromPayment(depositPayment, now);
  // D-06 : deux règlements PAID, on ne devine pas lequel rembourser : à faire à la main, au montant de l'avoir.
  if (paidPayments.length >= 2) return { kind: "MANUAL", amountCents: creditNoteTtcCents, code: "MULTIPLE_PAYMENTS" };
  if (paidPayments.length === 1) return fromPayment(paidPayments[0], now);
  // D-09 : payée hors Stripe, à rembourser à la main. C2 : une facture non payée n'a rien à rendre ici, l'encaissement
  // non réglé (débit SEPA) se traite après commit (02-07).
  return originalStatus === InvoiceStatus.PAID ? { kind: "MANUAL", amountCents: creditNoteTtcCents, code: null } : { kind: "NONE" };
}
