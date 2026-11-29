import { useState } from "react";
import { Link } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { usePublicSignupConfig } from "@/entities/auth/api";
import { resendOutcome } from "@/entities/auth/model";
import { requestPasswordReset } from "@/shared/lib/auth";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Skeleton } from "@/shared/ui/skeleton";

// Mot de passe oublié (ONB-02) — route publique, hors AppShell. L'écran de succès est identique que le
// compte existe ou non : seuls la limite de débit (429) et l'échec réseau, qui ne disent rien du compte,
// sont signalés. Sans SMTP, le formulaire est remplacé par la commande à lancer dans le conteneur.

const LINK_CLASS = "text-slate-900 underline underline-offset-2";
const H1_CLASS = "text-xl font-semibold tracking-tight text-slate-900";
const RESET_COMMAND = "docker compose exec api node apps/api/dist/cli.js reset-password <email>";

function BackToLogin() {
  const { t } = useTranslation();
  return (
    <Link to="/login" className={`${LINK_CLASS} mt-6 inline-flex min-h-6 items-center text-xs`}>
      {t("auth:forgot.back_to_login")}
    </Link>
  );
}

export function NoSmtpCard() {
  const { t } = useTranslation();
  return (
    <AuthCard size="sm">
      <h1 className={H1_CLASS}>{t("auth:forgot.title")}</h1>
      <div className="mt-6 rounded-md border border-slate-200 bg-slate-50 p-3">
        <p className="text-sm font-semibold text-slate-900">{t("auth:forgot.no_smtp_title")}</p>
        <p className="mt-2 text-sm text-slate-600">{t("auth:forgot.no_smtp_body")}</p>
        <pre
          tabIndex={0}
          role="region"
          // Le bloc de commande défile horizontalement : focalisable et nommé pour le clavier (WCAG 2.1.1).
          aria-label={t("auth:forgot.command_label")}
          className="mt-2 overflow-x-auto rounded-md bg-slate-100 p-3 font-mono text-xs text-slate-900 select-all"
        >
          {RESET_COMMAND}
        </pre>
        <p className="mt-2 text-xs text-slate-500">{t("auth:forgot.no_smtp_hint")}</p>
      </div>
      <BackToLogin />
    </AuthCard>
  );
}

function SentCard({ email }: { email: string }) {
  const { t } = useTranslation();
  return (
    <AuthCard size="sm">
      <h1 className={H1_CLASS}>{t("auth:check_email.title")}</h1>
      <p className="mt-4 text-sm text-slate-900">
        <Trans
          i18nKey="auth:forgot.sent_body"
          values={{ email }}
          components={{ email: <span className="break-all" /> }}
        />
      </p>
      <BackToLogin />
    </AuthCard>
  );
}

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const config = usePublicSignupConfig();
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const request = useMutation({ mutationFn: (address: string) => requestPasswordReset(address) });

  if (config.data?.smtpConfigured === false) return <NoSmtpCard />;
  if (sentTo !== null) return <SentCard email={sentTo} />;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (address === "") return;
    setErrorMessage(null);
    request.mutate(address, {
      onSuccess: () => setSentTo(address),
      onError: (error) => {
        const outcome = resendOutcome(error);
        if (outcome.kind === "sent") setSentTo(address);
        else setErrorMessage(outcome.message);
      },
    });
  };

  return (
    <AuthCard size="sm">
      <h1 className={H1_CLASS}>{t("auth:forgot.title")}</h1>
      <p className="mt-4 text-sm text-slate-600">{t("auth:forgot.intro")}</p>
      {config.isPending ? (
        <Skeleton className="mt-6 h-10 w-full" />
      ) : (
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
              aria-describedby={errorMessage !== null ? "forgot-error" : undefined}
            />
          </div>
          {errorMessage !== null && (
            <p
              id="forgot-error"
              role="alert"
              className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600"
            >
              {errorMessage}
            </p>
          )}
          <Button type="submit" className="w-full" disabled={request.isPending}>
            {request.isPending ? t("auth:forgot.sending") : t("auth:forgot.send")}
          </Button>
        </form>
      )}
      <BackToLogin />
    </AuthCard>
  );
}
