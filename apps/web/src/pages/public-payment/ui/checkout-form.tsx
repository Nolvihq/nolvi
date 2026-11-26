import { useRef, useState } from "react";
import { PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { i18n } from "@/shared/i18n";
import { Button } from "@/shared/ui/button";
import { formatPaymentAmount } from "../model";

// CheckoutForm — formulaire de paiement embarqué (Stripe Payment Element).
// Monté DANS <Elements> — useStripe() et useElements() sont disponibles.
//
// confirmPayment sur le PaymentIntent (pi_…) renvoyé par GET /api/public/payments/:token.
// T-3-card : clientSecret JAMAIS loggé.

// Résolu à l'appel : la langue de la page peut changer après l'import.
export function paymentFormLoadError(): string {
  return i18n.t("public-payment:checkout.load_error");
}

interface PayDisabledState {
  stripeReady: boolean;
  isProcessing: boolean;
  loadFailed: boolean;
}

// « Payer » reste bloqué tant que Stripe n'est pas prêt, pendant un paiement et si le Payment Element a échoué.
export function isPayDisabled({ stripeReady, isProcessing, loadFailed }: PayDisabledState): boolean {
  return !stripeReady || isProcessing || loadFailed;
}

interface CheckoutFormProps {
  amountCents: number;
  currency: string;
  onSucceeded: () => void;
  onProcessing: (processing: boolean) => void;
}

export function CheckoutForm({
  amountCents,
  currency,
  onSucceeded,
  onProcessing,
}: CheckoutFormProps) {
  const { t } = useTranslation();
  const stripe = useStripe();
  const elements = useElements();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);

  const formattedAmount = formatPaymentAmount(amountCents, currency);

  async function handleCardSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!stripe || !elements || isProcessing || loadFailed) return;

    setIsProcessing(true);
    onProcessing(true);
    setErrorMessage(null);

    const { error, paymentIntent } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: window.location.href,
      },
      redirect: "if_required",
    });

    if (error) {
      const failed = t("public-payment:checkout.failed");
      const msg = error.type === "card_error" || error.type === "validation_error" ? (error.message ?? failed) : failed;
      setErrorMessage(msg);
      setIsProcessing(false);
      onProcessing(false);
      setTimeout(() => errorRef.current?.focus(), 50);
    } else if (paymentIntent?.status === "succeeded") {
      setIsProcessing(false);
      onProcessing(false);
      onSucceeded();
    } else {
      setIsProcessing(false);
      onProcessing(false);
      setErrorMessage(t("public-payment:checkout.in_progress"));
    }
  }

  return (
    <form onSubmit={handleCardSubmit} noValidate>
      {/* Aucun log de l'événement : T-3-card, le client secret ne doit jamais sortir. */}
      <PaymentElement
        onLoadError={() => {
          setLoadFailed(true);
          setErrorMessage(paymentFormLoadError());
        }}
      />

      <Button
        type="submit"
        className="mt-4 h-11 w-full"
        disabled={isPayDisabled({ stripeReady: Boolean(stripe), isProcessing, loadFailed })}
        aria-busy={isProcessing}
      >
        {isProcessing ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            {t("public-payment:checkout.processing")}
          </>
        ) : (
          t("public-payment:checkout.pay", { amount: formattedAmount })
        )}
      </Button>

      {errorMessage && (
        <p
          ref={errorRef}
          role="alert"
          tabIndex={-1}
          className="mt-2 text-center text-xs text-red-600"
        >
          {errorMessage}
        </p>
      )}
    </form>
  );
}
