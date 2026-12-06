import { RefundFailureCode } from "@nolvi/shared";

// Classification d'une erreur levée par stripe.refunds.create (A4, C4). Fonction pure.
// Seuls `type`, `code` et `statusCode` sont lus : jamais le texte de l'erreur Stripe, qui peut contenir des
// identifiants (D-12). Les `type` sont les noms de classe du SDK stripe 22.2.1 (StripeConnectionError, ...),
// vérifiés par refund-errors.spec.ts contre les vraies classes.

export type RefundErrorOutcome =
  | { kind: "retry-same-key" }
  | { kind: "retry-new-key" }
  | { kind: "blocked"; reason: "DISPUTE_OPEN" }
  | { kind: "failed"; code: RefundFailureCode };

interface StripeErrorShape {
  type?: unknown;
  code?: unknown;
  statusCode?: unknown;
}

const STRIPE_CODE_PATTERN = /^[a-z0-9_]{1,64}$/;

// Codes qui se rejouent avec la MÊME clé d'idempotence : la requête n'a pas été traitée ou son résultat est rejouable.
const SAME_KEY_CODES: ReadonlySet<string> = new Set(["idempotency_key_in_use", "lock_timeout", "rate_limit"]);
const DISPUTE_CODES: ReadonlySet<string> = new Set(["charge_disputed", "refund_disputed_payment"]);
const ALREADY_REFUNDED_CODES: ReadonlySet<string> = new Set(["charge_already_refunded", "amount_too_large"]);

function readShape(err: unknown): StripeErrorShape {
  return typeof err === "object" && err !== null ? (err as StripeErrorShape) : {};
}

// Code Stripe borné pour les journaux et les lignes : jamais une chaîne libre. Même borne que stripeErrorCode
// de invoice-pay.service.ts.
export function boundedStripeCode(err: unknown): string {
  const { code } = readShape(err);
  return typeof code === "string" && STRIPE_CODE_PATTERN.test(code) ? code : "unknown";
}

export function classifyStripeError(err: unknown): RefundErrorOutcome {
  const { type, statusCode } = readShape(err);
  const code = boundedStripeCode(err);

  if (SAME_KEY_CODES.has(code)) return { kind: "retry-same-key" };
  // Aucune réponse reçue ou limite de débit : la requête peut être renvoyée telle quelle.
  if (type === "StripeConnectionError" || type === "StripeRateLimitError") return { kind: "retry-same-key" };

  if (type === "StripeInvalidRequestError") {
    if (DISPUTE_CODES.has(code)) return { kind: "blocked", reason: "DISPUTE_OPEN" };
    if (ALREADY_REFUNDED_CODES.has(code)) return { kind: "failed", code: RefundFailureCode.ALREADY_REFUNDED };
    if (code === "balance_insufficient") return { kind: "failed", code: RefundFailureCode.INSUFFICIENT_BALANCE };
    // Un 429 d'une requête invalide est une limite de débit déguisée.
    if (statusCode === 429) return { kind: "retry-same-key" };
    return { kind: "failed", code: RefundFailureCode.INVALID_REQUEST };
  }

  // 5xx, erreur inconnue, Error ou TypeError : l'issue est ambiguë. list-and-match puis nouvelle clé (C4).
  return { kind: "retry-new-key" };
}
