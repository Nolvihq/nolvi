import { describe, expect, it } from "vitest";
import Stripe from "stripe";
import { RefundFailureCode } from "@nolvi/shared";
import { boundedStripeCode, classifyStripeError } from "./refund-errors";
import { MAX_DISPATCH_ATTEMPTS, RETRY_BACKOFF_MS, nextAttemptDelayMs } from "./refund-backoff";

// Spike A4 : la classification est éprouvée contre les VRAIES classes d'erreur du SDK stripe 22.2.1 (construites par
// le SDK, y compris par sa fabrique `generate` à partir d'un statut HTTP), jamais seulement contre des objets faits main.

const { errors } = Stripe;
const HOUR_MS = 3_600_000;

describe("classifyStripeError sur les classes d'erreur réelles du SDK Stripe", () => {
  it("une StripeConnectionError (aucune réponse) se rejoue avec la même clé", () => {
    const err = new errors.StripeConnectionError({ message: "socket hang up", type: "api_connection_error" });

    expect(classifyStripeError(err)).toEqual({ kind: "retry-same-key" });
  });

  it("une StripeAPIError 500 (réponse ambiguë) se rejoue avec une nouvelle clé", () => {
    const err = errors.StripeError.generate({ message: "boom", type: "api_error", statusCode: 500 });

    expect(err).toBeInstanceOf(errors.StripeAPIError);
    expect(classifyStripeError(err)).toEqual({ kind: "retry-new-key" });
  });

  it("une StripeRateLimitError se rejoue avec la même clé", () => {
    const err = errors.StripeError.generate({ message: "slow down", type: "invalid_request_error", statusCode: 429 });

    expect(err).toBeInstanceOf(errors.StripeRateLimitError);
    expect(classifyStripeError(err)).toEqual({ kind: "retry-same-key" });
  });

  it("idempotency_key_in_use et lock_timeout se rejouent avec la même clé", () => {
    const inUse = errors.StripeError.generate({
      message: "in use",
      type: "idempotency_error",
      code: "idempotency_key_in_use",
      statusCode: 409,
    });
    const lock = new errors.StripeInvalidRequestError({
      message: "lock",
      type: "invalid_request_error",
      code: "lock_timeout",
      statusCode: 429,
    });

    expect(classifyStripeError(inUse)).toEqual({ kind: "retry-same-key" });
    expect(classifyStripeError(lock)).toEqual({ kind: "retry-same-key" });
  });

  it.each(["charge_disputed", "refund_disputed_payment"])(
    "une StripeInvalidRequestError %s bloque le remboursement (DISPUTE_OPEN)",
    (code) => {
      const err = errors.StripeError.generate({ message: "x", type: "invalid_request_error", code, statusCode: 400 });

      expect(err).toBeInstanceOf(errors.StripeInvalidRequestError);
      expect(classifyStripeError(err)).toEqual({ kind: "blocked", reason: "DISPUTE_OPEN" });
    },
  );

  it.each(["charge_already_refunded", "amount_too_large"])(
    "une StripeInvalidRequestError %s échoue en ALREADY_REFUNDED",
    (code) => {
      const err = errors.StripeError.generate({ message: "x", type: "invalid_request_error", code, statusCode: 400 });

      expect(classifyStripeError(err)).toEqual({ kind: "failed", code: RefundFailureCode.ALREADY_REFUNDED });
    },
  );

  it("balance_insufficient échoue en INSUFFICIENT_BALANCE", () => {
    const err = errors.StripeError.generate({
      message: "x",
      type: "invalid_request_error",
      code: "balance_insufficient",
      statusCode: 400,
    });

    expect(classifyStripeError(err)).toEqual({ kind: "failed", code: RefundFailureCode.INSUFFICIENT_BALANCE });
  });

  it("toute autre requête invalide échoue en INVALID_REQUEST", () => {
    const err = errors.StripeError.generate({
      message: "x",
      type: "invalid_request_error",
      code: "parameter_invalid_integer",
      statusCode: 400,
    });

    expect(classifyStripeError(err)).toEqual({ kind: "failed", code: RefundFailureCode.INVALID_REQUEST });
  });

  it("une Error simple, une TypeError, une valeur non-objet se rejouent avec une nouvelle clé", () => {
    expect(classifyStripeError(new Error("réseau"))).toEqual({ kind: "retry-new-key" });
    expect(classifyStripeError(new TypeError("undefined is not a function"))).toEqual({ kind: "retry-new-key" });
    expect(classifyStripeError(null)).toEqual({ kind: "retry-new-key" });
    expect(classifyStripeError("oups")).toEqual({ kind: "retry-new-key" });
  });
});

describe("boundedStripeCode", () => {
  it("renvoie le code Stripe seulement s'il respecte ^[a-z0-9_]{1,64}$", () => {
    expect(boundedStripeCode({ code: "charge_disputed" })).toBe("charge_disputed");
  });

  it("renvoie unknown pour un code absent, trop long ou contenant des caractères libres", () => {
    expect(boundedStripeCode({})).toBe("unknown");
    expect(boundedStripeCode(new Error("x"))).toBe("unknown");
    expect(boundedStripeCode({ code: "a".repeat(65) })).toBe("unknown");
    expect(boundedStripeCode({ code: "Re_123 secret=sk_live" })).toBe("unknown");
    expect(boundedStripeCode({ code: 42 })).toBe("unknown");
    expect(boundedStripeCode(null)).toBe("unknown");
  });
});

describe("paliers de reprise du remboursement", () => {
  it("la somme des paliers reste sous 24 h (rétention des clés d'idempotence Stripe, C4)", () => {
    const total = RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0);

    expect(total).toBeLessThan(24 * HOUR_MS);
  });

  it("nextAttemptDelayMs suit les paliers puis reste au dernier palier au-delà", () => {
    expect(nextAttemptDelayMs(1)).toBe(RETRY_BACKOFF_MS[0]);
    expect(nextAttemptDelayMs(2)).toBe(RETRY_BACKOFF_MS[1]);
    expect(nextAttemptDelayMs(RETRY_BACKOFF_MS.length)).toBe(RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1]);
    expect(nextAttemptDelayMs(MAX_DISPATCH_ATTEMPTS + 10)).toBe(RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1]);
  });

  it("nextAttemptDelayMs borne 0 et les valeurs négatives au premier palier", () => {
    expect(nextAttemptDelayMs(0)).toBe(RETRY_BACKOFF_MS[0]);
    expect(nextAttemptDelayMs(-3)).toBe(RETRY_BACKOFF_MS[0]);
  });
});
