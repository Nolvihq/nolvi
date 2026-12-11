import { describe, expect, it } from "vitest";
import Stripe from "stripe";
import type { StripeLike } from "@nolvi/payments";

// Preuve de compilation : le vrai client du SDK est assignable à StripeLike étendu (refunds, disputes,
// paymentIntents.retrieve avec expand). Si l'affectation ne type-check pas, on corrige l'interface, jamais le SDK.
// Aucune requête n'est envoyée à la construction.

describe("StripeLike étendu (Phase 2 remboursement) : compatible avec le SDK Stripe réel", () => {
  const client: StripeLike = new Stripe("sk_test_compat_only", { apiVersion: "2026-05-27.dahlia" });

  it("expose les méthodes de remboursement, de litige et de PaymentIntent utilisées par l'API", () => {
    expect(typeof client.refunds.create).toBe("function");
    expect(typeof client.refunds.list).toBe("function");
    expect(typeof client.refunds.retrieve).toBe("function");
    expect(typeof client.refunds.cancel).toBe("function");
    expect(typeof client.disputes.list).toBe("function");
    expect(typeof client.paymentIntents.retrieve).toBe("function");
  });
});
