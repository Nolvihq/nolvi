import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import type { PublicPayment } from "./api";
import { formatPaymentAmount, publicPaymentDisplay } from "./model";
import { paymentFormLoadError } from "./ui/checkout-form";

// Textes de la page de paiement publique en anglais : résolus à l'appel, donc la langue active fait foi.

function payment(overrides: Partial<PublicPayment> = {}): PublicPayment {
  return {
    clientSecret: "cs",
    kind: "DEPOSIT",
    amountCents: 123456,
    currency: "EUR",
    orgName: "Acme",
    locale: "en",
    alreadyPaid: false,
    invoice: null,
    ...overrides,
  };
}

describe("pages/public-payment/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("titre les trois natures de paiement en anglais", () => {
    expect(publicPaymentDisplay(payment())).toMatchObject({ title: "Pay your deposit" });
    expect(publicPaymentDisplay(payment({ kind: "BALANCE" }))).toMatchObject({ title: "Pay the balance" });
    expect(publicPaymentDisplay(payment({ kind: "INVOICE" }))).toMatchObject({ title: "Amount to pay" });
  });

  it("affiche numéro et échéance d'une facture à régler en anglais", () => {
    const display = publicPaymentDisplay(
      payment({ invoice: { number: "FA-2026-0001", dueDate: "2026-11-01T00:00:00.000Z" } }),
    );
    expect(display).toMatchObject({
      mode: "pay",
      subtitle: "Invoice FA-2026-0001",
      dueDateLabel: "Due date: 01/11/2026",
      successHeading: "Payment received. Thank you!",
      successBody: "Your payment has been recorded.",
    });
  });

  it("garde la copie d'acompte de confirmation en anglais", () => {
    expect(publicPaymentDisplay(payment())).toMatchObject({
      successHeading: "Payment confirmed",
      successBody: "Thank you. Your payment has been recorded.",
    });
  });

  it("annonce un paiement déjà réglé en anglais, facture ou non", () => {
    const invoice = { number: "FA-2026-0001", dueDate: null };
    expect(publicPaymentDisplay(payment({ alreadyPaid: true, clientSecret: null, invoice }))).toEqual({
      mode: "alreadyPaid",
      heading: "Invoice already paid",
      body: "This invoice has already been paid. No further payment is needed.",
    });
    expect(publicPaymentDisplay(payment({ alreadyPaid: true, clientSecret: null }))).toMatchObject({
      heading: "Payment already made",
    });
  });

  it("formate le montant à l'anglaise et suit la langue à l'appel", async () => {
    expect(formatPaymentAmount(123456, "EUR")).toBe("€1,234.56");
    await i18n.changeLanguage("fr");
    expect(formatPaymentAmount(123456, "EUR")).toMatch(/^1\s234,56\s€$/);
  });

  it("traduit le message d'échec de chargement du formulaire", () => {
    expect(paymentFormLoadError()).toBe(
      "The payment form could not load. Try again later or contact the sender of the invoice.",
    );
  });

  it("n'emploie ni tiret long ni lettre accentuée française", () => {
    const display = JSON.stringify(publicPaymentDisplay(payment({ invoice: { number: "X", dueDate: null } })));
    expect(display).not.toMatch(/[àâçéèêëîïôûù\u2013\u2014]/i);
  });
});
