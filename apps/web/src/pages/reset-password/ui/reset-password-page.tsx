import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import {
  authErrorMessage,
  INVALID_TOKEN_CODE,
  newPasswordErrorMessage,
  urlWithoutToken,
  validateNewPassword,
} from "@/entities/auth/model";
import { AuthRequestError, resetPassword } from "@/shared/lib/auth";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

// Choix d'un nouveau mot de passe (ONB-02) — route publique, hors AppShell. Le jeton vient de l'URL
// (`?token=`, posé par la redirection de l'API) ; sans jeton ou avec `?error`, même écran qu'un jeton
// invalide. Le jeton reste en mémoire de la page : il n'est ni persisté ni envoyé ailleurs qu'à l'API ;
// l'URL en est nettoyée dès la lecture (history.replaceState), le routeur gardant sa propre copie.

const H1_CLASS = "text-xl font-semibold tracking-tight text-slate-900";
const ERROR_ID = "reset-error";

function InvalidLinkCard() {
  const navigate = useNavigate();
  return (
    <AuthCard size="sm">
      <h1 className={H1_CLASS}>Lien invalide ou expiré</h1>
      <p className="mt-4 text-sm text-slate-900">
        Ce lien de réinitialisation ne fonctionne plus. Demandez-en un nouveau.
      </p>
      <Button type="button" className="mt-6 w-full" onClick={() => navigate("/forgot-password")}>
        Demander un nouveau lien
      </Button>
    </AuthCard>
  );
}

interface ResetFormProps {
  token: string;
  onInvalidToken: () => void;
}

function ResetForm({ token, onInvalidToken }: ResetFormProps) {
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const reset = useMutation({ mutationFn: (newPassword: string) => resetPassword(token, newPassword) });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const invalid = validateNewPassword(password, confirm);
    if (invalid !== null) {
      setErrorMessage(newPasswordErrorMessage(invalid));
      return;
    }
    setErrorMessage(null);
    reset.mutate(password, {
      onSuccess: () => navigate("/login?reset=1"),
      onError: (error) => {
        if (error instanceof AuthRequestError && error.code === INVALID_TOKEN_CODE) onInvalidToken();
        else setErrorMessage(authErrorMessage(error));
      },
    });
  };

  const describedBy = errorMessage !== null ? ERROR_ID : undefined;
  return (
    <AuthCard size="sm">
      <h1 className={`${H1_CLASS} mb-6`}>Nouveau mot de passe</h1>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="new-password">Nouveau mot de passe</Label>
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            aria-describedby={describedBy}
          />
          <p className="text-xs text-slate-500">8 caractères minimum.</p>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="confirm-password">Confirmer le mot de passe</Label>
          <Input
            id="confirm-password"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
            aria-describedby={describedBy}
          />
        </div>
        {errorMessage !== null && (
          <p id={ERROR_ID} role="alert" className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600">
            {errorMessage}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={reset.isPending}>
          {reset.isPending ? "Modification…" : "Changer le mot de passe"}
        </Button>
      </form>
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const [tokenRejected, setTokenRejected] = useState(false);
  const token = params.get("token");

  useEffect(() => {
    if (token !== null) window.history.replaceState(window.history.state, "", urlWithoutToken(window.location.href));
  }, [token]);

  if (tokenRejected || params.has("error") || token === null || token === "") {
    return <InvalidLinkCard />;
  }
  return <ResetForm token={token} onInvalidToken={() => setTokenRejected(true)} />;
}
