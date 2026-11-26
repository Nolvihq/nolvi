import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ResendFeedback,
  useResendWithCountdown,
} from "@/features/resend-verification-email/ui/resend-verification";
import { useSession } from "@/shared/lib/use-session";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

// Retour du lien de vérification (ONB-01) — route publique, hors AppShell. L'API redirige ici avec
// `?error=` quand le lien est invalide ou expiré. Le renvoi ne dit jamais si le compte existe.

const H1_CLASS = "text-xl font-semibold tracking-tight text-slate-900";

function VerifiedCard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const session = useSession();
  const hasSession = session.data != null;
  return (
    <AuthCard size="sm">
      <h1 className={H1_CLASS}>{t("auth:verify.confirmed_title")}</h1>
      <p className="mt-4 text-sm text-slate-900">{t("auth:verify.confirmed_body")}</p>
      <Button type="button" className="mt-6 w-full" onClick={() => navigate(hasSession ? "/" : "/login")}>
        {hasSession ? t("auth:verify.open_app") : t("auth:verify.sign_in")}
      </Button>
    </AuthCard>
  );
}

function ExpiredLinkCard() {
  const { t } = useTranslation();
  const [email, setEmail] = useState("");
  const { send, secondsLeft, isPending, outcome } = useResendWithCountdown(false);
  const isWaiting = secondsLeft > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (address === "" || isWaiting || isPending) return;
    send(address);
  };

  return (
    <AuthCard size="sm">
      <h1 className={H1_CLASS}>{t("auth:verify.expired_title")}</h1>
      <p className="mt-4 text-sm text-slate-900">{t("auth:verify.expired_body")}</p>
      <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="email">{t("auth:fields.email")}</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t("auth:fields.email_placeholder")}
            required
          />
        </div>
        <Button type="submit" className="w-full tabular-nums" disabled={isWaiting || isPending}>
          {isWaiting ? t("auth:resend.confirmation_wait", { seconds: secondsLeft }) : t("auth:resend.confirmation")}
        </Button>
        <ResendFeedback outcome={outcome} />
      </form>
    </AuthCard>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  return params.has("error") ? <ExpiredLinkCard /> : <VerifiedCard />;
}
