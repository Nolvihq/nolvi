import { describe, expect, it } from "vitest";
import type { PublicPayment } from "./api";
import { publicPaymentPath } from "./api";
import { PublicApiError } from "@/shared/api/public-client";
import { publicErrorState, publicPaymentDisplay, redirectReturnState } from "./model";

function payment(overrides: Partial<PublicPayment> = {}): PublicPayment {
  return {
    clientSecret: "cs",
    kind: "DEPOSIT",
    amountCents: 10000,
    currency: "EUR",
    orgName: "Acme",
    locale: "fr",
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

  it("WR-03 : un paiement INVOICE sans vue facture garde un titre de facture", () => {
    expect(publicPaymentDisplay(payment({ kind: "INVOICE" }))).toMatchObject({
      mode: "pay",
      title: "Montant à régler",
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

describe("redirectReturnState (CR-04 — retour de redirection Stripe)", () => {
  const SECRET_PARAM = "payment_intent_client_secret=pi_1_secret_x";

  it("ne change pas d'état sans client_secret dans l'URL", () => {
    expect(redirectReturnState("")).toBeNull();
    expect(redirectReturnState("?redirect_status=succeeded")).toBeNull();
  });

  it("succeeded seulement si Stripe confirme redirect_status=succeeded", () => {
    expect(redirectReturnState(`?${SECRET_PARAM}&redirect_status=succeeded`)).toBe("succeeded");
  });

  it("échec 3DS (redirect_status=failed) : reste sur le formulaire, pas de succès", () => {
    expect(redirectReturnState(`?${SECRET_PARAM}&redirect_status=failed`)).toBeNull();
  });

  it("paiement asynchrone (redirect_status=processing) : état processing, pas de succès", () => {
    expect(redirectReturnState(`?${SECRET_PARAM}&redirect_status=processing`)).toBe("processing");
  });

  it("client_secret sans redirect_status : aucune affirmation de succès", () => {
    expect(redirectReturnState(`?${SECRET_PARAM}`)).toBeNull();
  });
});

describe("publicPaymentPath (WR-12 — jeton encodé dans le chemin)", () => {
  it("encode les caractères de contrôle de chemin du jeton", () => {
    expect(publicPaymentPath("a%2F..%2Fb")).toBe("/public/payments/a%252F..%252Fb");
    expect(publicPaymentPath("a/../b")).toBe("/public/payments/a%2F..%2Fb");
  });

  it("laisse intact un jeton base64url", () => {
    expect(publicPaymentPath("AbC_-123")).toBe("/public/payments/AbC_-123");
  });
});

describe("publicErrorState", () => {
  it("410 valide : expiré avec agence et contact", () => {
    const error = new PublicApiError(410, { expired: true, orgName: "Acme", contactEmail: "c@a.fr" });
    expect(publicErrorState(error)).toEqual({ kind: "expired", orgName: "Acme", contactEmail: "c@a.fr" });
  });

  it("410 sans contactEmail : null, aucun repli", () => {
    const error = new PublicApiError(410, { expired: true, orgName: "Acme", contactEmail: null });
    expect(publicErrorState(error)).toEqual({ kind: "expired", orgName: "Acme", contactEmail: null });
  });

  it("contactEmail non-string ou sans @ : null", () => {
    expect(publicErrorState(new PublicApiError(410, { orgName: "Acme", contactEmail: 42 }))).toMatchObject({
      contactEmail: null,
    });
    expect(publicErrorState(new PublicApiError(410, { orgName: "Acme", contactEmail: "pas-un-email" }))).toMatchObject({
      contactEmail: null,
    });
  });

  it("410 au corps invalide : indisponible", () => {
    expect(publicErrorState(new PublicApiError(410, { expired: true }))).toEqual({ kind: "unavailable" });
    expect(publicErrorState(new PublicApiError(410, { orgName: 12 }))).toEqual({ kind: "unavailable" });
    expect(publicErrorState(new PublicApiError(410))).toEqual({ kind: "unavailable" });
    expect(publicErrorState(new PublicApiError(410, "texte"))).toEqual({ kind: "unavailable" });
  });

  it("404 et erreur réseau : indisponible, sans agence", () => {
    expect(publicErrorState(new PublicApiError(404, { orgName: "Acme" }))).toEqual({ kind: "unavailable" });
    expect(publicErrorState(new TypeError("Failed to fetch"))).toEqual({ kind: "unavailable" });
  });
});
