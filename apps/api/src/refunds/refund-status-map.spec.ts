import { describe, expect, it } from "vitest";
import { RefundFailureCode, RefundStatus } from "@nolvi/shared";
import { REFUND_TRANSITIONS, canTransition, isLiveStripeRefund, mapFailureReason, mapStripeRefund } from "./refund-state";

// Table de correspondance Stripe -> statut de ligne et table des transitions (C1, réglé par 02-01 checkpoint 3).
// Fonctions pures : aucun accès base, aucun réseau.

const ctx = (previous: RefundStatus, paymentIntentStatus?: string | null) => ({ previous, paymentIntentStatus });

describe("mapStripeRefund : statut Stripe vers statut de ligne", () => {
  it("pending donne PENDING et succeeded donne SUCCEEDED, sans code", () => {
    expect(mapStripeRefund({ status: "pending" }, ctx("SUBMITTING"))).toEqual({ status: "PENDING", failureCode: null });
    expect(mapStripeRefund({ status: "succeeded" }, ctx("PENDING"))).toEqual({ status: "SUCCEEDED", failureCode: null });
  });

  it("failed + insufficient_funds donne FAILED INSUFFICIENT_BALANCE", () => {
    expect(mapStripeRefund({ status: "failed", failure_reason: "insufficient_funds" }, ctx("PENDING"))).toEqual({
      status: "FAILED",
      failureCode: RefundFailureCode.INSUFFICIENT_BALANCE,
    });
  });

  it.each(["declined", "expired_or_canceled_card", "lost_or_stolen_card"])(
    "failed + %s donne FAILED BANK_DECLINED",
    (reason) => {
      expect(mapStripeRefund({ status: "failed", failure_reason: reason }, ctx("PENDING"))).toEqual({
        status: "FAILED",
        failureCode: RefundFailureCode.BANK_DECLINED,
      });
    },
  );

  it("failed alors que la ligne était SUCCEEDED donne FAILED LATE_FAILURE (C1)", () => {
    expect(mapStripeRefund({ status: "failed", failure_reason: "declined" }, ctx("SUCCEEDED"))).toEqual({
      status: "FAILED",
      failureCode: RefundFailureCode.LATE_FAILURE,
    });
  });

  it("failed sans raison connue donne FAILED UNKNOWN", () => {
    expect(mapStripeRefund({ status: "failed", failure_reason: null }, ctx("PENDING"))).toEqual({
      status: "FAILED",
      failureCode: RefundFailureCode.UNKNOWN,
    });
  });

  it("canceled avec un PaymentIntent non encaissé donne NOT_REQUIRED", () => {
    expect(mapStripeRefund({ status: "canceled" }, ctx("PENDING", "requires_payment_method"))).toEqual({
      status: "NOT_REQUIRED",
      failureCode: null,
    });
    expect(mapStripeRefund({ status: "canceled" }, ctx("PENDING"))).toEqual({ status: "NOT_REQUIRED", failureCode: null });
  });

  it("canceled avec un PaymentIntent succeeded (annulé au tableau de bord) donne FAILED CANCELED", () => {
    expect(mapStripeRefund({ status: "canceled" }, ctx("PENDING", "succeeded"))).toEqual({
      status: "FAILED",
      failureCode: RefundFailureCode.CANCELED,
    });
  });

  it("requires_action donne FAILED REQUIRES_ACTION", () => {
    expect(mapStripeRefund({ status: "requires_action" }, ctx("SUBMITTING"))).toEqual({
      status: "FAILED",
      failureCode: RefundFailureCode.REQUIRES_ACTION,
    });
  });

  it("un statut null ou inconnu donne PENDING sans code et sans lever", () => {
    expect(mapStripeRefund({ status: null }, ctx("SUBMITTING"))).toEqual({ status: "PENDING", failureCode: null });
    expect(mapStripeRefund({ status: "weird_new_status" }, ctx("PENDING"))).toEqual({
      status: "PENDING",
      failureCode: null,
    });
  });
});

describe("mapFailureReason", () => {
  it("renvoie UNKNOWN pour une raison absente ou hors liste", () => {
    expect(mapFailureReason(null)).toBe(RefundFailureCode.UNKNOWN);
    expect(mapFailureReason(undefined)).toBe(RefundFailureCode.UNKNOWN);
    expect(mapFailureReason("merchant_request")).toBe(RefundFailureCode.UNKNOWN);
  });
});

describe("isLiveStripeRefund : un remboursement échoué ou annulé est de l'historique (C1)", () => {
  it("est faux pour failed et canceled", () => {
    expect(isLiveStripeRefund({ status: "failed" })).toBe(false);
    expect(isLiveStripeRefund({ status: "canceled" })).toBe(false);
  });

  it("est vrai pour pending, succeeded, requires_action et null", () => {
    expect(isLiveStripeRefund({ status: "pending" })).toBe(true);
    expect(isLiveStripeRefund({ status: "succeeded" })).toBe(true);
    expect(isLiveStripeRefund({ status: "requires_action" })).toBe(true);
    expect(isLiveStripeRefund({ status: null })).toBe(true);
  });
});

describe("REFUND_TRANSITIONS et canTransition", () => {
  const ALL = Object.values(RefundStatus);

  it("autorise SUCCEEDED -> FAILED et rien d'autre depuis SUCCEEDED", () => {
    expect(canTransition("SUCCEEDED", "FAILED")).toBe(true);
    expect(REFUND_TRANSITIONS.SUCCEEDED).toEqual(["FAILED"]);
    expect(canTransition("SUCCEEDED", "PENDING")).toBe(false);
  });

  it("MANUAL_DONE n'a aucune transition sortante", () => {
    expect(REFUND_TRANSITIONS.MANUAL_DONE).toEqual([]);
    for (const to of ALL) expect(canTransition("MANUAL_DONE", to)).toBe(false);
  });

  it("NOT_REQUIRED -> QUEUED est permis (paiement encaissé finalement, plan 02-07)", () => {
    expect(canTransition("NOT_REQUIRED", "QUEUED")).toBe(true);
  });

  it("QUEUED -> MANUAL_DONE est refusé (D-19 répond 409)", () => {
    expect(canTransition("QUEUED", "MANUAL_DONE")).toBe(false);
  });

  it("encode la table exacte du plan pour chaque statut", () => {
    expect(REFUND_TRANSITIONS).toEqual({
      QUEUED: ["SUBMITTING", "BLOCKED", "NOT_REQUIRED"],
      BLOCKED: ["SUBMITTING", "BLOCKED", "NOT_REQUIRED", "MANUAL_DONE"],
      SUBMITTING: ["QUEUED", "PENDING", "SUCCEEDED", "FAILED", "BLOCKED", "NOT_REQUIRED"],
      PENDING: ["SUCCEEDED", "FAILED", "NOT_REQUIRED"],
      SUCCEEDED: ["FAILED"],
      FAILED: ["QUEUED", "MANUAL_DONE", "PENDING", "SUCCEEDED"],
      MANUAL_REQUIRED: ["MANUAL_DONE"],
      NOT_REQUIRED: ["QUEUED"],
      MANUAL_DONE: [],
    });
  });
});
