import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Info } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  LEGAL_DOCUMENT_SLUG,
  normalizeInstallCode,
  type PublicSignupConfigDto,
} from "@kessel/shared";
import { useResendVerificationEmail, usePublicSignupConfig } from "@/entities/auth/api";
import {
  authErrorField,
  authErrorMessage,
  canSubmitSignup,
  EMAIL_NOT_VERIFIED_CODE,
  installCodeInputValue,
  loginTabs,
  resendOutcome,
  type AuthField,
  type LoginTab,
  type ResendOutcome,
} from "@/entities/auth/model";
import { AuthRequestError, signIn, signUp } from "@/shared/lib/auth";
import { SESSION_QUERY_KEY } from "@/shared/lib/use-session";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Skeleton } from "@/shared/ui/skeleton";
import { ALTCHA_CHALLENGE_URL, AltchaWidget, type AltchaState } from "@/features/altcha-widget/ui/altcha-widget";
import { ResendFeedback } from "@/features/resend-verification-email/ui/resend-verification";
import { CheckEmailCard } from "./check-email-card";
import { hasOAuthQuery, resumeOAuthUrl } from "../lib/oauth-flow";

// Page login/signup — hors AppShell (pas de sidebar, pas de session requise).
// Les onglets suivent la config publique (instance ouverte, fermée vide, fermée avec comptes).
// Après connexion, invalide le cache session → redirect vers / (la garde d'accès prend le relais).
// Après inscription : session créée (instance sans vérification d'email) → /, sinon écran « Vérifiez
// votre boîte mail ». Aucun message du serveur n'est affiché (authErrorMessage).

const ERROR_ID = "auth-error";
const FIELD_ERROR_CLASS = "rounded-md bg-red-50 px-3 py-2 text-xs text-red-600";
const NOTICE_CLASS = "rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600";
const LINK_CLASS = "text-slate-900 underline underline-offset-2";
const INVALID_FIELD_CLASS = "border-red-400";
const OAUTH_NOTICE = "Un assistant IA demande l'accès à Kessel. Connectez-vous pour choisir ce que vous l'autorisez à faire.";

const TAB_LABEL: Readonly<Record<LoginTab, string>> = {
  login: "Connexion",
  signup: "Créer un compte",
  "first-account": "Créer le premier compte",
};

function tabClass(isActive: boolean): string {
  const base = "h-8 flex-1 rounded text-sm transition-colors";
  return isActive
    ? `${base} bg-slate-900 font-semibold text-white`
    : `${base} text-slate-600 hover:bg-slate-50`;
}

interface ModeTabsProps {
  tabs: LoginTab[];
  active: LoginTab;
  onChange: (tab: LoginTab) => void;
}

function ModeTabs({ tabs, active, onChange }: ModeTabsProps) {
  return (
    <div className="mb-6 flex rounded-md border border-slate-200 p-1">
      {tabs.map((tab) => (
        <button
          key={tab}
          type="button"
          aria-pressed={tab === active}
          onClick={() => onChange(tab)}
          className={tabClass(tab === active)}
        >
          {TAB_LABEL[tab]}
        </button>
      ))}
    </div>
  );
}

interface FieldProps {
  id: string;
  label: string;
  help?: string;
  hasError: boolean;
  footer?: React.ReactNode;
  children: (describedBy: string | undefined) => React.ReactNode;
}

function Field({ id, label, help, hasError, footer, children }: FieldProps) {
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
      {footer}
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
  return (
    <div className="flex items-start gap-2">
      <Checkbox id="accept-terms" checked={checked} onCheckedChange={onChange} className="mt-1" />
      <label htmlFor="accept-terms" className="text-sm text-slate-900">
        J'accepte les{" "}
        <a
          href={`/legal/${LEGAL_DOCUMENT_SLUG.terms}`}
          target="_blank"
          rel="noopener noreferrer"
          className={LINK_CLASS}
        >
          conditions d'utilisation
        </a>
        {versionSuffix(config?.termsVersion)} et la{" "}
        <a
          href={`/legal/${LEGAL_DOCUMENT_SLUG.privacy}`}
          target="_blank"
          rel="noopener noreferrer"
          className={LINK_CLASS}
        >
          politique de confidentialité
        </a>
        {versionSuffix(config?.privacyVersion)}.
      </label>
    </div>
  );
}

function AiMention({ ai }: { ai: NonNullable<PublicSignupConfigDto["ai"]> }) {
  const region = ai.region ? `, traitement : ${ai.region}` : "";
  return (
    <p className="text-xs text-slate-500">
      Les fonctions IA envoient le contenu de vos briefs à {ai.provider}
      {region}. Vous pourrez les désactiver dans IA & quotas.
    </p>
  );
}

function UnverifiedResend({ email }: { email: string }) {
  const resend = useResendVerificationEmail();
  const [outcome, setOutcome] = useState<ResendOutcome | null>(null);
  const handleClick = () => {
    setOutcome(null);
    resend.mutate(email, {
      onSuccess: () => setOutcome(resendOutcome(null)),
      onError: (error) => setOutcome(resendOutcome(error)),
    });
  };
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        disabled={resend.isPending}
        onClick={handleClick}
        className={`${LINK_CLASS} inline-flex min-h-6 items-center self-start text-xs disabled:opacity-50`}
      >
        Renvoyer l'email de confirmation
      </button>
      <ResendFeedback outcome={outcome} />
    </div>
  );
}

const CAPTCHA_PENDING_TEXT = "Vérification anti-robot en cours…";

function submitLabel(isSignup: boolean, loading: boolean): string {
  if (isSignup) return loading ? "Création…" : "Créer le compte";
  return loading ? "Connexion…" : "Se connecter";
}

interface AuthFormProps {
  tab: LoginTab;
  config: PublicSignupConfigDto | undefined;
  onVerificationPending: (email: string) => void;
}

function AuthForm({ tab, config, onVerificationPending }: AuthFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [installCode, setInstallCode] = useState("");
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const { search } = useLocation();
  const queryClient = useQueryClient();
  // Captcha ALTCHA : la charge n'est valable que pour UN envoi (usage unique côté API). Après chaque tentative,
  // le widget est remonté (clé) pour obtenir un nouveau défi à la soumission suivante.
  const captchaPayload = useRef<string | null>(null);
  const [captchaState, setCaptchaState] = useState<AltchaState>("unverified");
  const [captchaKey, setCaptchaKey] = useState(0);

  const isSignup = tab !== "login";
  const isFirstAccount = tab === "first-account";
  const hasError = error !== null;
  const errorField: AuthField | null = authErrorField(error);
  const canSubmit = !isSignup || canSubmitSignup({ acceptTerms, firstAccount: isFirstAccount, installCode });
  const captchaActive = isSignup && config?.captchaEnabled === true;
  const needsVerification =
    error instanceof AuthRequestError && error.code === EMAIL_NOT_VERIFIED_CODE;

  useEffect(() => setError(null), [tab]);
  useEffect(() => {
    if (errorField !== null) document.getElementById(errorField)?.focus();
  }, [error, errorField]);

  const enterApp = async () => {
    // Flux d'autorisation d'un assistant IA : la connexion reprend l'autorisation (puis /consent) au lieu de /.
    const resumeUrl = resumeOAuthUrl(search);
    if (resumeUrl !== null) {
      window.location.assign(resumeUrl);
      return;
    }
    await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
    navigate("/");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    // Résolution en cours : le widget relance l'envoi lui-même une fois la preuve de travail terminée.
    if (captchaActive && captchaState === "verifying") return;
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
        ...(isFirstAccount ? { installCode: normalizeInstallCode(installCode) } : {}),
        ...(captchaActive && captchaPayload.current !== null ? { captchaPayload: captchaPayload.current } : {}),
      });
      if (sessionCreated) await enterApp();
      else onVerificationPending(email);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
      if (captchaActive) {
        captchaPayload.current = null;
        setCaptchaState("unverified");
        setCaptchaKey((key) => key + 1);
      }
    }
  };

  const invalidClass = (field: AuthField) => (errorField === field ? INVALID_FIELD_CLASS : undefined);

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      {isSignup && (
        <Field id="name" label="Nom" hasError={hasError}>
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

      <Field id="email" label="Email" hasError={hasError}>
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
            aria-invalid={errorField === "email" || undefined}
            className={invalidClass("email")}
          />
        )}
      </Field>

      <Field
        id="password"
        label="Mot de passe"
        help={isSignup ? "8 caractères minimum." : undefined}
        hasError={hasError}
        footer={
          !isSignup && (
            <Link to="/forgot-password" className={`${LINK_CLASS} inline-flex min-h-6 items-center self-start text-xs`}>
              Mot de passe oublié ?
            </Link>
          )
        }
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
            aria-invalid={errorField === "password" || undefined}
            className={invalidClass("password")}
          />
        )}
      </Field>

      {isFirstAccount && (
        <Field
          id="install-code"
          label="Code d'installation"
          help="Il s'affiche une seule fois dans les journaux de l'API au démarrage, tant qu'aucun compte n'existe."
          hasError={hasError}
        >
          {(describedBy) => (
            <Input
              id="install-code"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={installCode}
              onChange={(e) => setInstallCode(installCodeInputValue(e.target.value))}
              placeholder="XXXX-XXXX"
              required
              aria-describedby={describedBy}
              aria-invalid={errorField === "install-code" || undefined}
              className={`font-mono ${invalidClass("install-code") ?? ""}`}
            />
          )}
        </Field>
      )}

      {isSignup && <TermsCheckbox checked={acceptTerms} config={config} onChange={setAcceptTerms} />}
      {isSignup && config?.ai && <AiMention ai={config.ai} />}

      {captchaActive && (
        <>
          <AltchaWidget
            key={captchaKey}
            challengeUrl={ALTCHA_CHALLENGE_URL}
            onPayload={(payload) => {
              captchaPayload.current = payload;
            }}
            onStateChange={setCaptchaState}
          />
          <p role="status" className="text-xs text-slate-500">
            {captchaState === "verifying" ? CAPTCHA_PENDING_TEXT : null}
          </p>
        </>
      )}

      {hasError && (
        <p id={ERROR_ID} role="alert" className={FIELD_ERROR_CLASS}>
          {authErrorMessage(error)}
        </p>
      )}
      {needsVerification && <UnverifiedResend email={email} />}

      <Button type="submit" className="w-full" disabled={loading || !canSubmit}>
        {submitLabel(isSignup, loading)}
      </Button>
    </form>
  );
}

function LoginNotices() {
  const [params] = useSearchParams();
  const messages = [
    params.get("deleted") === "1" ? "Votre organisation et votre compte ont été supprimés." : null,
    params.get("reset") === "1" ? "Mot de passe modifié. Connectez-vous." : null,
  ].filter((message): message is string => message !== null);
  return (
    <>
      {messages.map((message) => (
        <p key={message} role="status" className={`mb-6 ${NOTICE_CLASS}`}>
          {message}
        </p>
      ))}
    </>
  );
}

function OAuthNotice() {
  return (
    <div role="status" className={`mb-6 flex items-start gap-2 ${NOTICE_CLASS}`}>
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p>{OAUTH_NOTICE}</p>
    </div>
  );
}

function ConfigUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <p className="mb-6 text-xs text-slate-500">
      Impossible de vérifier si l'inscription est ouverte.{" "}
      <button type="button" onClick={onRetry} className={LINK_CLASS}>
        Réessayer
      </button>
    </p>
  );
}

export function LoginPage() {
  const [selected, setSelected] = useState<LoginTab | null>(null);
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);
  const configQuery = usePublicSignupConfig();

  const configState = configQuery.isError ? "error" : (configQuery.data ?? null);
  const { tabs, defaultTab, configUnavailable } = loginTabs(configState);
  const active = selected !== null && tabs.includes(selected) ? selected : defaultTab;
  const showTabs = tabs.length > 1 || tabs[0] === "first-account";
  const { search } = useLocation();
  const isOAuthFlow = hasOAuthQuery(search);

  if (pendingVerificationEmail !== null) {
    return (
      <CheckEmailCard
        email={pendingVerificationEmail}
        isOAuthFlow={isOAuthFlow}
        onUseAnotherAddress={() => setPendingVerificationEmail(null)}
      />
    );
  }

  return (
    <AuthCard size="sm">
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Kessel</h1>
        <p className="mt-1 text-sm text-slate-500">
          {active === "login" ? "Connectez-vous à votre espace." : "Créez votre compte."}
        </p>
      </div>

      {isOAuthFlow && <OAuthNotice />}
      <LoginNotices />
      {configQuery.isPending && <Skeleton className="mb-6 h-8 w-full" />}
      {showTabs && <ModeTabs tabs={tabs} active={active} onChange={setSelected} />}
      {active === "first-account" && (
        <p className={`mb-6 ${NOTICE_CLASS}`}>
          Cette instance n'a pas encore de compte. Le premier compte devient propriétaire. Saisissez le
          code d'installation affiché dans les journaux du conteneur (docker compose logs api).
        </p>
      )}
      {configUnavailable && <ConfigUnavailable onRetry={() => void configQuery.refetch()} />}

      <AuthForm tab={active} config={configQuery.data} onVerificationPending={setPendingVerificationEmail} />
    </AuthCard>
  );
}
