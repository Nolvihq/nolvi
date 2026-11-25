import { Trans, useTranslation } from "react-i18next";
import {
  ResendFeedback,
  useResendWithCountdown,
} from "@/features/resend-verification-email/ui/resend-verification";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";

interface CheckEmailCardProps {
  email: string;
  // Inscription ouverte depuis la demande d'un assistant IA : aucune reprise automatique après la vérification.
  isOAuthFlow?: boolean;
  onUseAnotherAddress: () => void;
}

export function CheckEmailCard({ email, isOAuthFlow = false, onUseAnotherAddress }: CheckEmailCardProps) {
  const { t } = useTranslation();
  const { send, secondsLeft, isPending, outcome } = useResendWithCountdown(true);

  const isWaiting = secondsLeft > 0;
  return (
    <AuthCard size="sm">
      <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("auth:check_email.title")}</h1>
      <p className="mt-4 text-sm text-slate-900">
        <Trans
          i18nKey="auth:check_email.body"
          values={{ email }}
          components={{ email: <span className="break-all" /> }}
        />
      </p>
      <p className="mt-2 text-xs text-slate-500">{t("auth:check_email.spam_hint")}</p>
      {isOAuthFlow && <p className="mt-2 text-xs text-slate-500">{t("auth:check_email.oauth_relaunch")}</p>}
      <div className="mt-6 flex flex-col gap-2">
        <Button
          type="button"
          variant="outline"
          className="w-full tabular-nums"
          disabled={isWaiting || isPending}
          onClick={() => send(email)}
        >
          {isWaiting ? t("auth:check_email.resend_wait", { seconds: secondsLeft }) : t("auth:check_email.resend")}
        </Button>
        <ResendFeedback outcome={outcome} />
      </div>
      <button
        type="button"
        onClick={onUseAnotherAddress}
        className="mt-6 inline-flex min-h-6 items-center text-xs text-slate-900 underline underline-offset-2"
      >
        {t("auth:check_email.use_another")}
      </button>
    </AuthCard>
  );
}
