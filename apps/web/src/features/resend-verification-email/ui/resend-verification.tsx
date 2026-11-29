import { useEffect, useState } from "react";
import { useResendVerificationEmail } from "@/entities/auth/api";
import { resendOutcome, type ResendOutcome } from "@/entities/auth/model";

// Délai avant un nouvel envoi, côté web. L'API limite aussi le débit (429) et reste l'autorité.
const RESEND_DELAY_SECONDS = 60;
const TICK_MS = 1000;

// Retour d'un renvoi : identique que le compte existe ou non. `role="status"` annonce le succès,
// `role="alert"` la limite de débit ou l'échec réseau.
export function ResendFeedback({ outcome }: { outcome: ResendOutcome | null }) {
  if (outcome === null) return null;
  const isError = outcome.kind === "error";
  return (
    <p
      role={isError ? "alert" : "status"}
      className={isError ? "text-xs text-red-600" : "text-xs text-slate-500"}
    >
      {outcome.message}
    </p>
  );
}

// Renvoi de l'email de confirmation avec compte à rebours de 60 s. `startWaiting` : un email vient
// d'être envoyé (écran « Vérifiez votre boîte mail »), le bouton démarre désactivé.
export function useResendWithCountdown(startWaiting: boolean) {
  const resend = useResendVerificationEmail();
  const [secondsLeft, setSecondsLeft] = useState(startWaiting ? RESEND_DELAY_SECONDS : 0);
  const [outcome, setOutcome] = useState<ResendOutcome | null>(null);

  useEffect(() => {
    if (secondsLeft <= 0) return undefined;
    const timer = setTimeout(() => setSecondsLeft((current) => current - 1), TICK_MS);
    return () => clearTimeout(timer);
  }, [secondsLeft]);

  const send = (email: string) => {
    setSecondsLeft(RESEND_DELAY_SECONDS);
    setOutcome(null);
    resend.mutate(email, {
      onSuccess: () => setOutcome(resendOutcome(null)),
      onError: (error) => setOutcome(resendOutcome(error)),
    });
  };

  return { send, secondsLeft, isPending: resend.isPending, outcome };
}
