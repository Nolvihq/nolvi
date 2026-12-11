import { describe, expect, it } from "vitest";
import { chooseRefundSource } from "./refund-source";

// Décision pure « d'où vient l'argent à rembourser » (D-06 à D-09, A5, C2). Aucune base, aucun Nest : la même fonction
// servira le dialogue de confirmation (plan 02-06).

const NOW = new Date("2026-12-07T10:00:00.000Z");
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 86_400_000);

const payment = (overrides: Partial<{ id: string; amountCents: number; paidAt: Date | null }> = {}) => ({
  id: "pay-1",
  amountCents: 12_000,
  paidAt: daysAgo(10),
  ...overrides,
});

const base = {
  originalStatus: "PAID" as const,
  depositPayment: null,
  paidPayments: [] as ReturnType<typeof payment>[],
  creditNoteTtcCents: 12_000,
  now: NOW,
};

describe("chooseRefundSource", () => {
  it.each([0, -500])("avoir à %i centime(s) : NONE quels que soient les paiements", (ttc) => {
    const result = chooseRefundSource({ ...base, paidPayments: [payment()], creditNoteTtcCents: ttc });

    expect(result).toEqual({ kind: "NONE" });
  });

  it("acompte : le Payment de l'acompte PAID est remboursé pour son montant (D-07, D-08)", () => {
    const deposit = { ...payment({ id: "dep-1", amountCents: 3_000 }), status: "PAID" as const };

    const result = chooseRefundSource({ ...base, depositPayment: deposit, creditNoteTtcCents: 3_600 });

    expect(result).toEqual({ kind: "STRIPE", paymentId: "dep-1", amountCents: 3_000 });
  });

  it("acompte dont le Payment est passé hors fenêtre : MANUAL REFUND_WINDOW au montant du paiement", () => {
    const deposit = { ...payment({ id: "dep-1", amountCents: 3_000, paidAt: daysAgo(171) }), status: "PAID" as const };

    const result = chooseRefundSource({ ...base, depositPayment: deposit, creditNoteTtcCents: 3_600 });

    expect(result).toEqual({ kind: "MANUAL", amountCents: 3_000, code: "REFUND_WINDOW" });
  });

  it("acompte dont le Payment n'est pas PAID et facture PAID : retombe sur le règlement hors Stripe", () => {
    const deposit = { ...payment({ id: "dep-1" }), status: "PENDING" as const };

    const result = chooseRefundSource({ ...base, depositPayment: deposit });

    expect(result).toEqual({ kind: "MANUAL", amountCents: 12_000, code: null });
  });

  it("un seul paiement PAID il y a 10 jours : STRIPE au montant du paiement", () => {
    const result = chooseRefundSource({ ...base, paidPayments: [payment({ amountCents: 7_000 })] });

    expect(result).toEqual({ kind: "STRIPE", paymentId: "pay-1", amountCents: 7_000 });
  });

  it("un seul paiement PAID il y a 171 jours : MANUAL REFUND_WINDOW au montant du paiement (A5)", () => {
    const result = chooseRefundSource({ ...base, paidPayments: [payment({ paidAt: daysAgo(171) })] });

    expect(result).toEqual({ kind: "MANUAL", amountCents: 12_000, code: "REFUND_WINDOW" });
  });

  it("un paiement PAID il y a exactement 170 jours reste dans la fenêtre", () => {
    const result = chooseRefundSource({ ...base, paidPayments: [payment({ paidAt: daysAgo(170) })] });

    expect(result.kind).toBe("STRIPE");
  });

  it("un paiement sans date d'encaissement compte comme dans la fenêtre", () => {
    const result = chooseRefundSource({ ...base, paidPayments: [payment({ paidAt: null })] });

    expect(result.kind).toBe("STRIPE");
  });

  it("deux paiements PAID : MANUAL MULTIPLE_PAYMENTS au montant de l'avoir (D-06)", () => {
    const result = chooseRefundSource({
      ...base,
      paidPayments: [payment({ id: "pay-1" }), payment({ id: "pay-2" })],
      creditNoteTtcCents: 12_000,
    });

    expect(result).toEqual({ kind: "MANUAL", amountCents: 12_000, code: "MULTIPLE_PAYMENTS" });
  });

  it("aucun paiement PAID et facture PAID : MANUAL sans code au montant de l'avoir (D-09)", () => {
    const result = chooseRefundSource({ ...base, creditNoteTtcCents: 9_990 });

    expect(result).toEqual({ kind: "MANUAL", amountCents: 9_990, code: null });
  });

  it("aucun paiement PAID et facture ISSUED : NONE (C2, l'encaissement non réglé se traite après commit)", () => {
    const result = chooseRefundSource({ ...base, originalStatus: "ISSUED" });

    expect(result).toEqual({ kind: "NONE" });
  });
});
