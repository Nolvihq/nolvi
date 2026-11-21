import {
  ResendFeedback,
  useResendWithCountdown,
} from "@/features/resend-verification-email/ui/resend-verification";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";

interface CheckEmailCardProps {
  email: string;
  onUseAnotherAddress: () => void;
}

export function CheckEmailCard({ email, onUseAnotherAddress }: CheckEmailCardProps) {
  const { send, secondsLeft, isPending, outcome } = useResendWithCountdown(true);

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
          disabled={isWaiting || isPending}
          onClick={() => send(email)}
        >
          {isWaiting ? `Renvoyer l'email (${secondsLeft} s)` : "Renvoyer l'email"}
        </Button>
        <ResendFeedback outcome={outcome} />
      </div>
      <button
        type="button"
        onClick={onUseAnotherAddress}
        className="mt-6 inline-flex min-h-6 items-center text-xs text-slate-900 underline underline-offset-2"
      >
        Utiliser une autre adresse
      </button>
    </AuthCard>
  );
}
