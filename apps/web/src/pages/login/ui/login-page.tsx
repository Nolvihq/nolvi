import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { LEGAL_DOCUMENT_SLUG, type PublicSignupConfigDto } from "@kessel/shared";
import { usePublicSignupConfig } from "@/entities/auth/api";
import { authErrorMessage, canSubmitSignup } from "@/entities/auth/model";
import { signIn, signUp } from "@/shared/lib/auth";
import { SESSION_QUERY_KEY } from "@/shared/lib/use-session";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { CheckEmailCard } from "./check-email-card";

// Page login/signup — hors AppShell (pas de sidebar, pas de session requise).
// Deux modes : "login" et "signup" basculés via un onglet.
// Après connexion, invalide le cache session → redirect vers / (la garde d'accès prend le relais).
// Après inscription : session créée (instance sans vérification d'email) → /, sinon écran « Vérifiez
// votre boîte mail ». Aucun message du serveur n'est affiché (authErrorMessage).

type Mode = "login" | "signup";

const ERROR_ID = "auth-error";
const FIELD_ERROR_CLASS = "rounded-md bg-red-50 px-3 py-2 text-xs text-red-600";

function tabClass(isActive: boolean): string {
  const base = "h-8 flex-1 rounded text-sm transition-colors";
  return isActive
    ? `${base} bg-slate-900 font-semibold text-white`
    : `${base} text-slate-600 hover:bg-slate-50`;
}

interface ModeTabsProps {
  mode: Mode;
  onChange: (mode: Mode) => void;
}

function ModeTabs({ mode, onChange }: ModeTabsProps) {
  return (
    <div className="mb-6 flex rounded-md border border-slate-200 p-1">
      <button
        type="button"
        aria-pressed={mode === "login"}
        onClick={() => onChange("login")}
        className={tabClass(mode === "login")}
      >
        Connexion
      </button>
      <button
        type="button"
        aria-pressed={mode === "signup"}
        onClick={() => onChange("signup")}
        className={tabClass(mode === "signup")}
      >
        Créer un compte
      </button>
    </div>
  );
}

interface FieldProps {
  id: string;
  label: string;
  help?: string;
  hasError: boolean;
  children: (describedBy: string | undefined) => React.ReactNode;
}

function Field({ id, label, help, hasError, children }: FieldProps) {
  const helpId = help ? `${id}-help` : undefined;
  const describedBy = [helpId, hasError ? ERROR_ID : undefined].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {children(describedBy)}
      {help && (
        <p id={helpId} className="text-xs text-slate-500">
          {help}
        </p>
      )}
    </div>
  );
}

function versionSuffix(version: string | undefined): string {
  return version ? ` (version ${version})` : "";
}

interface TermsCheckboxProps {
  checked: boolean;
  config: PublicSignupConfigDto | undefined;
  onChange: (checked: boolean) => void;
}

function TermsCheckbox({ checked, config, onChange }: TermsCheckboxProps) {
  const linkClass = "text-slate-900 underline underline-offset-2";
  return (
    <div className="flex items-start gap-2">
      <Checkbox id="accept-terms" checked={checked} onCheckedChange={onChange} className="mt-1" />
      <label htmlFor="accept-terms" className="text-sm text-slate-900">
        J'accepte les{" "}
        <a
          href={`/legal/${LEGAL_DOCUMENT_SLUG.terms}`}
          target="_blank"
          rel="noopener noreferrer"
          className={linkClass}
        >
          conditions d'utilisation
        </a>
        {versionSuffix(config?.termsVersion)} et la{" "}
        <a
          href={`/legal/${LEGAL_DOCUMENT_SLUG.privacy}`}
          target="_blank"
          rel="noopener noreferrer"
          className={linkClass}
        >
          politique de confidentialité
        </a>
        {versionSuffix(config?.privacyVersion)}.
      </label>
    </div>
  );
}

export function LoginPage() {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: config } = usePublicSignupConfig();

  const isSignup = mode === "signup";
  const canSubmit = !isSignup || canSubmitSignup({ acceptTerms, firstAccount: false, installCode: "" });

  const enterApp = async () => {
    await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
    navigate("/");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setLoading(true);
    try {
      if (!isSignup) {
        await signIn(email, password);
        await enterApp();
        return;
      }
      const { sessionCreated } = await signUp({
        email,
        password,
        name: name.trim() || email.split("@")[0],
        acceptTerms,
      });
      if (sessionCreated) await enterApp();
      else setPendingVerificationEmail(email);
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  if (pendingVerificationEmail !== null) {
    return (
      <CheckEmailCard
        email={pendingVerificationEmail}
        onUseAnotherAddress={() => setPendingVerificationEmail(null)}
      />
    );
  }

  return (
    <AuthCard size="sm">
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Kessel</h1>
        <p className="mt-1 text-sm text-slate-500">
          {isSignup ? "Créez votre compte." : "Connectez-vous à votre espace."}
        </p>
      </div>

      <ModeTabs mode={mode} onChange={setMode} />

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {isSignup && (
          <Field id="name" label="Nom" hasError={error !== null}>
            {(describedBy) => (
              <Input
                id="name"
                type="text"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jean Dupont"
                aria-describedby={describedBy}
              />
            )}
          </Field>
        )}

        <Field id="email" label="Email" hasError={error !== null}>
          {(describedBy) => (
            <Input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="vous@exemple.fr"
              required
              aria-describedby={describedBy}
            />
          )}
        </Field>

        <Field
          id="password"
          label="Mot de passe"
          help={isSignup ? "8 caractères minimum." : undefined}
          hasError={error !== null}
        >
          {(describedBy) => (
            <Input
              id="password"
              type="password"
              autoComplete={isSignup ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
              minLength={8}
              aria-describedby={describedBy}
            />
          )}
        </Field>

        {isSignup && <TermsCheckbox checked={acceptTerms} config={config} onChange={setAcceptTerms} />}

        {error && (
          <p id={ERROR_ID} role="alert" className={FIELD_ERROR_CLASS}>
            {error}
          </p>
        )}

        <Button type="submit" className="w-full" disabled={loading || !canSubmit}>
          {submitLabel(isSignup, loading)}
        </Button>
      </form>
    </AuthCard>
  );
}

function submitLabel(isSignup: boolean, loading: boolean): string {
  if (isSignup) return loading ? "Création…" : "Créer le compte";
  return loading ? "Connexion…" : "Se connecter";
}
