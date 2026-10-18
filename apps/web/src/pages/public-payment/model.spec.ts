import { describe, expect, it } from "vitest";
import type { PublicPayment } from "./api";
import { publicPaymentDisplay } from "./model";

function payment(overrides: Partial<PublicPayment> = {}): PublicPayment {
  return {
    clientSecret: "cs",
    kind: "DEPOSIT",
    amountCents: 10000,
    currency: "EUR",
    orgName: "Acme",
    alreadyPaid: false,
    invoice: null,
    ...overrides,
  };
}

describe("publicPaymentDisplay", () => {
  it("garde le titre d'acompte pour un paiement DEPOSIT sans facture", () => {
    expect(publicPaymentDisplay(payment())).toMatchObject({
      mode: "pay",
      title: "Régler votre acompte",
      subtitle: null,
      dueDateLabel: null,
    });
  });

  it("garde le titre de solde pour un paiement BALANCE sans facture", () => {
    expect(publicPaymentDisplay(payment({ kind: "BALANCE" }))).toMatchObject({
      mode: "pay",
      title: "Régler le solde",
    });
  });

  it("affiche numéro et échéance pour une facture à régler", () => {
    const display = publicPaymentDisplay(
      payment({ invoice: { number: "FA-2026-0001", dueDate: "2026-11-01T00:00:00.000Z" } }),
    );
    expect(display).toMatchObject({
      mode: "pay",
      title: "Montant à régler",
      subtitle: "Facture FA-2026-0001",
      dueDateLabel: "Échéance : 01/11/2026",
    });
  });

  it("omet l'échéance quand la facture n'en a pas", () => {
    const display = publicPaymentDisplay(payment({ invoice: { number: "FA-2026-0002", dueDate: null } }));
    expect(display).toMatchObject({ mode: "pay", dueDateLabel: null });
  });

  it("utilise la copie facture pour la confirmation de paiement", () => {
    const display = publicPaymentDisplay(
      payment({ invoice: { number: "FA-2026-0001", dueDate: null } }),
    );
    expect(display).toMatchObject({ mode: "pay", successHeading: "Paiement reçu. Merci !" });
  });

  it("conserve la copie d'acompte pour la confirmation de paiement", () => {
    expect(publicPaymentDisplay(payment())).toMatchObject({
      mode: "pay",
      successHeading: "Paiement confirmé",
      successBody: "Merci. Votre paiement a bien été enregistré.",
    });
  });

  it("passe en alreadyPaid pour une facture déjà réglée", () => {
    const display = publicPaymentDisplay(
      payment({ alreadyPaid: true, clientSecret: null, invoice: { number: "FA-2026-0001", dueDate: null } }),
    );
    expect(display).toEqual({
      mode: "alreadyPaid",
      heading: "Facture déjà payée",
      body: "Cette facture a déjà été réglée. Aucun paiement supplémentaire n'est nécessaire.",
    });
  });

  it("ne montre jamais de formulaire sans clientSecret", () => {
    const display = publicPaymentDisplay(
      payment({ alreadyPaid: false, clientSecret: null, invoice: { number: "FA-2026-0001", dueDate: null } }),
    );
    expect(display.mode).toBe("alreadyPaid");
  });
});
