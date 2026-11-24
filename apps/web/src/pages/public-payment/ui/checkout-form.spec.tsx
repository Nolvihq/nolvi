import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CheckoutForm, PAYMENT_FORM_LOAD_ERROR, isPayDisabled } from "./checkout-form";

// Échec de chargement du Payment Element Stripe : « Payer » est bloqué et un message role=alert explique
// pourquoi. Stripe.js est simulé (le vrai iframe ne tourne pas en node) ; le déclenchement réel de
// onLoadError n'est pas rejoué ici.

const captured = vi.hoisted(() => ({ props: undefined as Record<string, unknown> | undefined }));

vi.mock("@stripe/react-stripe-js", () => ({
  PaymentElement: (props: Record<string, unknown>) => {
    captured.props = props;
    return null;
  },
  useStripe: () => ({}),
  useElements: () => ({}),
}));

function renderForm(): string {
  return renderToStaticMarkup(
    <CheckoutForm amountCents={12000} currency="EUR" onSucceeded={vi.fn()} onProcessing={vi.fn()} />,
  );
}

describe("CheckoutForm", () => {
  it("branche onLoadError sur le Payment Element", () => {
    renderForm();

    expect(captured.props?.onLoadError).toBeTypeOf("function");
  });

  it("rend « Payer » actif et sans message d'erreur au chargement", () => {
    const html = renderForm();

    expect(html).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>Payer/);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("n&#x27;a pas pu se charger");
  });
});

describe("isPayDisabled", () => {
  const READY = { stripeReady: true, isProcessing: false, loadFailed: false };

  it("est faux seulement quand Stripe est prêt, au repos et chargé", () => {
    expect(isPayDisabled(READY)).toBe(false);
  });

  it("est vrai quand le formulaire n'a pas pu se charger", () => {
    expect(isPayDisabled({ ...READY, loadFailed: true })).toBe(true);
  });

  it("est vrai pendant le traitement", () => {
    expect(isPayDisabled({ ...READY, isProcessing: true })).toBe(true);
  });

  it("est vrai quand Stripe n'est pas prêt", () => {
    expect(isPayDisabled({ ...READY, stripeReady: false })).toBe(true);
  });
});

describe("PAYMENT_FORM_LOAD_ERROR", () => {
  it("garde le message verbatim", () => {
    expect(PAYMENT_FORM_LOAD_ERROR).toBe(
      "Le formulaire de paiement n'a pas pu se charger. Réessayez plus tard ou contactez l'émetteur de la facture.",
    );
  });
});
