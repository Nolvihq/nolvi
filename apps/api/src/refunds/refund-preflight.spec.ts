import { describe, expect, it } from "vitest";
import { channelOf, decidePreflight } from "./refund-preflight";

// RFD-03 (D-16, D-17, C3) : une branche par cas de la décision de pré-vol, sans base ni réseau.

const succeeded = { status: "succeeded", latest_charge: { payment_method_details: { type: "card" } } };
const dispute = (status: string) => ({ status });

describe("decidePreflight : état du PaymentIntent", () => {
  it("un PaymentIntent annulé n'a rien à rembourser", () => {
    expect(decidePreflight({ status: "canceled" }, [])).toEqual({ kind: "not-required" });
  });

  it("un PaymentIntent en cours de traitement (débit SEPA non réglé) bloque en PAYMENT_UNSETTLED", () => {
    expect(decidePreflight({ status: "processing" }, [])).toEqual({ kind: "block", reason: "PAYMENT_UNSETTLED" });
  });

  it("un statut absent compte comme inconnu et bloque en PAYMENT_UNSETTLED", () => {
    expect(decidePreflight({}, [])).toEqual({ kind: "block", reason: "PAYMENT_UNSETTLED" });
  });

  it.each(["requires_payment_method", "requires_confirmation", "requires_action"])(
    "un PaymentIntent redevenu payable (%s) est annulé puis clos",
    (status) => {
      expect(decidePreflight({ status }, [])).toEqual({ kind: "cancel-and-close" });
    },
  );

  it("un statut inconnu bloque en PAYMENT_UNSETTLED plutôt que d'envoyer", () => {
    expect(decidePreflight({ status: "requires_capture" }, [])).toEqual({ kind: "block", reason: "PAYMENT_UNSETTLED" });
  });
});

describe("decidePreflight : litiges d'un PaymentIntent encaissé", () => {
  it("RFD-03 / vide : aucun litige et PaymentIntent encaissé, le remboursement part", () => {
    expect(decidePreflight(succeeded, [])).toEqual({ kind: "proceed", channel: "CARD" });
  });

  it.each(["needs_response", "under_review"])("un litige %s bloque en DISPUTE_OPEN", (status) => {
    expect(decidePreflight(succeeded, [dispute(status)])).toEqual({ kind: "block", reason: "DISPUTE_OPEN" });
  });

  it("un litige perdu bloque en DISPUTE_LOST", () => {
    expect(decidePreflight(succeeded, [dispute("lost")])).toEqual({ kind: "block", reason: "DISPUTE_LOST" });
  });

  it("un litige perdu l'emporte sur un litige ouvert", () => {
    expect(decidePreflight(succeeded, [dispute("needs_response"), dispute("lost")])).toEqual({
      kind: "block",
      reason: "DISPUTE_LOST",
    });
  });

  it.each(["warning_needs_response", "warning_under_review", "warning_closed", "won", "prevented"])(
    "C3 : un litige %s ne bloque pas, le remboursement part",
    (status) => {
      expect(decidePreflight(succeeded, [dispute(status)])).toEqual({ kind: "proceed", channel: "CARD" });
    },
  );

  it("un litige gagné à côté d'une demande d'information laisse partir le remboursement", () => {
    expect(decidePreflight(succeeded, [dispute("won"), dispute("warning_closed")]).kind).toBe("proceed");
  });
});

describe("channelOf", () => {
  it("une charge carte donne CARD", () => {
    expect(channelOf({ payment_method_details: { type: "card" } })).toBe("CARD");
  });

  it("une charge sepa_debit donne SEPA_DEBIT", () => {
    expect(channelOf({ payment_method_details: { type: "sepa_debit" } })).toBe("SEPA_DEBIT");
  });

  it("un autre type de paiement donne OTHER", () => {
    expect(channelOf({ payment_method_details: { type: "ideal" } })).toBe("OTHER");
  });

  it("un identifiant de charge non développé, une charge absente ou sans détail donnent OTHER", () => {
    expect(channelOf("ch_123")).toBe("OTHER");
    expect(channelOf(null)).toBe("OTHER");
    expect(channelOf(undefined)).toBe("OTHER");
    expect(channelOf({ payment_method_details: null })).toBe("OTHER");
  });

  it("le canal SEPA remonte dans la décision de départ", () => {
    const intent = { status: "succeeded", latest_charge: { payment_method_details: { type: "sepa_debit" } } };
    expect(decidePreflight(intent, [])).toEqual({ kind: "proceed", channel: "SEPA_DEBIT" });
  });
});
