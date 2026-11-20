import { useEffect, useState } from "react";
import { useResendVerificationEmail } from "@/entities/auth/api";
import { resendOutcome, type ResendOutcome } from "@/entities/auth/model";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";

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

interface CheckEmailCardProps {
  email: string;
  onUseAnotherAddress: () => void;
}

export function CheckEmailCard({ email, onUseAnotherAddress }: CheckEmailCardProps) {
  const resend = useResendVerificationEmail();
  const [secondsLeft, setSecondsLeft] = useState(RESEND_DELAY_SECONDS);
  const [outcome, setOutcome] = useState<ResendOutcome | null>(null);

  useEffect(() => {
    if (secondsLeft <= 0) return undefined;
    const timer = setTimeout(() => setSecondsLeft((current) => current - 1), TICK_MS);
    return () => clearTimeout(timer);
  }, [secondsLeft]);

  const handleResend = () => {
    setSecondsLeft(RESEND_DELAY_SECONDS);
    setOutcome(null);
    resend.mutate(email, {
      onSuccess: () => setOutcome(resendOutcome(null)),
      onError: (error) => setOutcome(resendOutcome(error)),
    });
  };

  const isWaiting = secondsLeft > 0;
  return (
    <AuthCard size="sm">
      <h1 className="text-xl font-semibold tracking-tight text-slate-900">Vérifiez votre boîte mail</h1>
      <p className="mt-4 text-sm text-slate-900">
        Nous avons envoyé un lien de confirmation à <span className="break-all">{email}</span>. Ouvrez-le
        pour activer votre compte. S'il ne fonctionne plus, demandez-en un nouveau.
      </p>
      <p className="mt-2 text-xs text-slate-500">Pensez à vérifier vos courriers indésirables.</p>
      <div className="mt-6 flex flex-col gap-2">
        <Button
          type="button"
          variant="outline"
          className="w-full tabular-nums"
          disabled={isWaiting || resend.isPending}
          onClick={handleResend}
        >
          {isWaiting ? `Renvoyer l'email (${secondsLeft} s)` : "Renvoyer l'email"}
        </Button>
        <ResendFeedback outcome={outcome} />
      </div>
      <button
        type="button"
        onClick={onUseAnotherAddress}
        className="mt-6 text-xs text-slate-900 underline underline-offset-2"
      >
        Utiliser une autre adresse
      </button>
    </AuthCard>
  );
}
