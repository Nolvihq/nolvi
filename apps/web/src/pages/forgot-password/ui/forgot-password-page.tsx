import { useState } from "react";
import { Link } from "react-router-dom";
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
// Le bloc de commande défile horizontalement : focalisable et nommé pour le clavier (WCAG 2.1.1).
const RESET_COMMAND_LABEL = "Commande de réinitialisation du mot de passe";

function BackToLogin() {
  return (
    <Link to="/login" className={`${LINK_CLASS} mt-6 inline-flex min-h-6 items-center text-xs`}>
      Retour à la connexion
    </Link>
  );
}

export function NoSmtpCard() {
  return (
    <AuthCard size="sm">
      <h1 className={H1_CLASS}>Mot de passe oublié</h1>
      <div className="mt-6 rounded-md border border-slate-200 bg-slate-50 p-3">
        <p className="text-sm font-semibold text-slate-900">Cette instance n'envoie pas d'emails.</p>
        <p className="mt-2 text-sm text-slate-600">
          Pour réinitialiser un mot de passe, l'administrateur de l'instance lance cette commande dans le
          conteneur :
        </p>
        <pre
          tabIndex={0}
          role="region"
          aria-label={RESET_COMMAND_LABEL}
          className="mt-2 overflow-x-auto rounded-md bg-slate-100 p-3 font-mono text-xs text-slate-900 select-all"
        >
          {RESET_COMMAND}
        </pre>
        <p className="mt-2 text-xs text-slate-500">
          Le nouveau mot de passe s'affiche une seule fois dans le terminal.
        </p>
      </div>
      <BackToLogin />
    </AuthCard>
  );
}

function SentCard({ email }: { email: string }) {
  return (
    <AuthCard size="sm">
      <h1 className={H1_CLASS}>Vérifiez votre boîte mail</h1>
      <p className="mt-4 text-sm text-slate-900">
        Si un compte existe pour <span className="break-all">{email}</span>, un lien de réinitialisation
        vient d'être envoyé.
      </p>
      <BackToLogin />
    </AuthCard>
  );
}

export function ForgotPasswordPage() {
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
      <h1 className={H1_CLASS}>Mot de passe oublié</h1>
      <p className="mt-4 text-sm text-slate-600">
        Saisissez votre adresse email. Si un compte existe, vous recevrez un lien pour choisir un nouveau
        mot de passe.
      </p>
      {config.isPending ? (
        <Skeleton className="mt-6 h-10 w-full" />
      ) : (
        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="vous@exemple.fr"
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
            {request.isPending ? "Envoi…" : "Envoyer le lien"}
          </Button>
        </form>
      )}
      <BackToLogin />
    </AuthCard>
  );
}
