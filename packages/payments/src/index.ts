// @kessel/payments — SEUL point d'export public du domaine paiements (FOUND-05).
// La logique domaine (PaymentService) consomme @kessel/db + @kessel/shared uniquement.
// Les controllers apps/api l'injectent via DI NestJS. @kessel/proposals N'IMPORTE JAMAIS ce package.

export { PaymentService, PAYMENT_LINK_TTL_DAYS } from "./payment.service";
export type {
  CreateDepositArgs,
  CreateDepositResult,
  CreateDepositPending,
  CreateBalanceArgs,
  CreateBalanceResult,
  PublicPaymentView,
  ExpiredPaymentView,
  PaymentWriter,
  PaymentReceivedPayload,
  PaymentWebhookResult,
} from "./payment.service";

export {
  STRIPE_CLIENT,
  generatePaymentToken,
  hashPaymentToken,
  derivePaymentToken,
  isPayablePaymentIntent,
} from "./stripe.tokens";
export type { StripeLike } from "./stripe.tokens";

export { stripeProvider } from "./stripe.provider";
