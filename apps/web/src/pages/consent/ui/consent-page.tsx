import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Ban, Eye, Loader2, PenLine, type LucideIcon } from "lucide-react";
import type { McpConsentContextDto } from "@kessel/shared";
import { useConsentContext, useConsentDecision } from "@/entities/mcp-connection/api";
import {
  consentLoadState,
  consentRights,
  consentSubmitFailure,
  displayClientName,
  isSafeRedirectUrl,
  NEVER_RIGHTS,
  redirectHost,
  roleLabel,
} from "@/entities/mcp-connection/consent";
import { AuthCard } from "@/widgets/auth-card/ui/auth-card";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Label } from "@/shared/ui/label";
import { PageError } from "@/shared/ui/page-states";
import { Skeleton } from "@/shared/ui/skeleton";

// Écran de consentement OAuth d'un assistant IA (MCP-04, UI-SPEC S1, D-01, D-02, D-03, D-05, D-11).
// `ConsentScreen` est pur (aucun hook de données ni de routeur, liens en <a>) pour pouvoir être rendu en HTML
// statique en test ; `ConsentPage` lit les hooks. Le nom de l'application est une déclaration non vérifiée : texte
// brut, jamais de HTML, de logo ni de lien issu de l'application ; l'hôte de retour est la seule donnée de confiance
// affichée. Aucun message du serveur n'est affiché : seuls ses codes changent l'écran.

const TITLE_CLASS = "break-words text-xl font-semibold tracking-tight text-slate-900 outline-none";
const LINK_CLASS = "text-slate-900 underline underline-offset-2";
const ACTIONS_CLASS = "mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end";
const BUTTON_CLASS = "w-full sm:w-auto";
const SETTINGS_ASSISTANTS_PATH = "/settings/assistants";
const HOME_PATH = "/";
const ONBOARDING_PATH = "/onboarding";
const REDIRECT_FALLBACK_MS = 2000;

export type ConsentState =
  | "loading"
  | "network-error"
  | "unknown-error"
  | "invalid"
  | "no-org"
  | "disabled"
  | "ready"
  | "submitting"
  | "submit-error"
  | "redirecting"
  | "done-accepted"
  | "done-refused";

type SubmitOutcome = Extract<
  ConsentState,
  "submit-error" | "disabled" | "invalid" | "no-org" | "redirecting" | "done-accepted" | "done-refused"
>;

export interface ConsentScreenProps {
  state: ConsentState;
  context: McpConsentContextDto | null;
  readOnly: boolean;
  onReadOnlyChange: (readOnly: boolean) => void;
  onDecide: (accept: boolean) => void;
  isFramed?: boolean;
  onRetry?: () => void;
  onNavigate?: (path: string) => void;
  headingRef?: RefObject<HTMLHeadingElement | null>;
}

function ConsentSkeleton() {
  const { t } = useTranslation();
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only" role="status">
        {t("consent:page.loading")}
      </span>
      <Skeleton className="h-6 w-3/4" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
      <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Skeleton className="h-10 w-full sm:w-24" />
        <Skeleton className="h-10 w-full sm:w-28" />
      </div>
    </div>
  );
}

interface MessageScreenProps {
  title: string;
  body?: ReactNode;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  children?: ReactNode;
}

// Écran dédié d'un état sans formulaire : titre focalisé, corps, actions (jamais un bouton Autoriser).
function MessageScreen({ title, body, headingRef, children }: MessageScreenProps) {
  return (
    <>
      <h1 ref={headingRef} tabIndex={-1} className={TITLE_CLASS}>
        {title}
      </h1>
      {body && <p className="mt-2 break-words text-sm text-slate-500">{body}</p>}
      {children && <div className={ACTIONS_CLASS}>{children}</div>}
    </>
  );
}

interface RightRowProps {
  icon: LucideIcon;
  text: string;
}

function RightRow({ icon: Icon, text }: RightRowProps) {
  return (
    <li className="flex items-start gap-2 text-sm text-slate-900">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
      <span className="min-w-0 break-words">{text}</span>
    </li>
  );
}

interface DefinitionRowProps {
  term: string;
  children: ReactNode;
}

function DefinitionRow({ term, children }: DefinitionRowProps) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:gap-4">
      <dt className="shrink-0 text-sm text-slate-500 sm:w-28">{term}</dt>
      <dd className="min-w-0 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

interface ConsentFormProps {
  context: McpConsentContextDto;
  state: ConsentState;
  readOnly: boolean;
  onReadOnlyChange: (readOnly: boolean) => void;
  onDecide: (accept: boolean) => void;
  headingRef?: RefObject<HTMLHeadingElement | null>;
}

function ConsentForm({ context, state, readOnly, onReadOnlyChange, onDecide, headingRef }: ConsentFormProps) {
  const { t } = useTranslation();
  const rights = consentRights(context.role, context.requestedWrite);
  const isReadOnly = rights.readOnlyForced || readOnly;
  const isBusy = state === "submitting";
  const host = redirectHost(context.redirectUri);
  const helpText = rights.forcedReason ?? t("consent:page.read_only_help");

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1} className={TITLE_CLASS}>
        {t("consent:page.title", { name: displayClientName(context.clientName) })}
      </h1>
      <p className="mt-1 text-xs text-slate-500">{t("consent:page.declared_name")}</p>

      <dl className="mt-6 flex flex-col gap-2">
        <DefinitionRow term={t("consent:page.return_to")}>
          <span className="break-all font-mono text-xs">{host ?? context.redirectUri}</span>
        </DefinitionRow>
        <DefinitionRow term={t("consent:page.organisation")}>{context.orgName}</DefinitionRow>
        <DefinitionRow term={t("consent:page.your_role")}>{roleLabel(context.role)}</DefinitionRow>
      </dl>

      <h2 className="mt-6 text-sm font-semibold text-slate-900">{t("consent:page.can_heading")}</h2>
      <ul aria-live="polite" className="mt-2 flex flex-col gap-2">
        <RightRow icon={Eye} text={rights.readRight} />
        {!isReadOnly && rights.writeRights.map((text) => <RightRow key={text} icon={PenLine} text={text} />)}
      </ul>

      <h2 className="mt-6 text-sm font-semibold text-slate-900">{t("consent:page.never_heading")}</h2>
      <ul className="mt-2 flex flex-col gap-2">
        {NEVER_RIGHTS.map((text) => (
          <RightRow key={text} icon={Ban} text={text} />
        ))}
      </ul>

      <div className="mt-6 flex items-start gap-2">
        <Checkbox
          id="consent-read-only"
          className="mt-0.5"
          checked={isReadOnly}
          disabled={rights.readOnlyForced || isBusy}
          onCheckedChange={onReadOnlyChange}
          aria-describedby="consent-read-only-help"
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor="consent-read-only">{t("consent:page.read_only")}</Label>
          <p id="consent-read-only-help" className="text-xs text-slate-500">
            {helpText}
          </p>
        </div>
      </div>

      <p className="mt-6 text-xs text-slate-500">
        {t("consent:page.revoke_before")}{" "}
        <a href={SETTINGS_ASSISTANTS_PATH} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          {t("consent:page.revoke_link")}
        </a>
        .
      </p>

      {state === "submit-error" && (
        <p role="alert" className="mt-6 rounded-md bg-red-50 px-3 py-2 text-xs text-red-600">
          {t("consent:page.submit_error")}
        </p>
      )}

      <div className={ACTIONS_CLASS}>
        <Button type="button" variant="outline" className={BUTTON_CLASS} disabled={isBusy} onClick={() => onDecide(false)}>
          {t("consent:page.refuse")}
        </Button>
        <Button type="button" className={BUTTON_CLASS} disabled={isBusy} aria-busy={isBusy} onClick={() => onDecide(true)}>
          {isBusy ? t("consent:page.allowing") : t("consent:page.allow")}
        </Button>
      </div>
    </>
  );
}

function RedirectingNotice({ context, headingRef }: Pick<ConsentFormProps, "context" | "headingRef">) {
  const { t } = useTranslation();
  const host = redirectHost(context.redirectUri) ?? context.redirectUri;
  return (
    <div role="status" className="flex items-center gap-2">
      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-slate-500" aria-hidden="true" />
      <h1 ref={headingRef} tabIndex={-1} className="break-words text-sm text-slate-900 outline-none">
        {t("consent:page.return_to")} <span className="break-all font-mono text-xs">{host}</span>…
      </h1>
    </div>
  );
}

function DisabledScreen({ context, onDecide, headingRef }: Pick<ConsentFormProps, "context" | "onDecide" | "headingRef">) {
  const { t } = useTranslation();
  const isOwner = context.role === "owner";
  return (
    <MessageScreen
      title={t("consent:page.disabled_title")}
      body={isOwner ? t("consent:page.disabled_body_owner") : t("consent:page.disabled_body_member")}
      headingRef={headingRef}
    >
      {isOwner && (
        <a href={SETTINGS_ASSISTANTS_PATH} className={`${LINK_CLASS} inline-flex min-h-10 items-center justify-center text-sm`}>
          {t("consent:page.open_settings")}
        </a>
      )}
      <Button type="button" variant="outline" className={BUTTON_CLASS} onClick={() => onDecide(false)}>
        {t("consent:page.refuse")}
      </Button>
    </MessageScreen>
  );
}

function ScreenBody(props: ConsentScreenProps) {
  const { state, context, onDecide, onRetry, onNavigate, headingRef } = props;
  const { t } = useTranslation();
  const navigate = (path: string) => () => onNavigate?.(path);

  switch (state) {
    case "loading":
      return <ConsentSkeleton />;
    case "network-error":
      return <PageError heading={t("consent:page.load_error_heading")} onRetry={() => onRetry?.()} />;
    case "unknown-error":
      return <PageError heading={t("consent:page.load_error_heading")} body={t("consent:page.unknown_error_body")} onRetry={() => onRetry?.()} />;
    case "invalid":
      return (
        <MessageScreen title={t("consent:page.invalid_title")} body={t("consent:page.invalid_body")} headingRef={headingRef}>
          <Button type="button" variant="outline" className={BUTTON_CLASS} onClick={navigate(HOME_PATH)}>
            {t("consent:page.open_kessel")}
          </Button>
        </MessageScreen>
      );
    case "no-org":
      return (
        <MessageScreen title={t("consent:page.no_org_title")} body={t("consent:page.no_org_body")} headingRef={headingRef}>
          <Button type="button" variant="outline" className={BUTTON_CLASS} onClick={navigate(ONBOARDING_PATH)}>
            {t("consent:page.no_org_cta")}
          </Button>
        </MessageScreen>
      );
    case "done-accepted":
      return <MessageScreen title={t("consent:page.accepted_title")} body={t("consent:page.accepted_body")} headingRef={headingRef} />;
    case "done-refused":
      return <MessageScreen title={t("consent:page.refused_title")} body={t("consent:page.refused_body")} headingRef={headingRef} />;
    case "disabled":
      return context && <DisabledScreen context={context} onDecide={onDecide} headingRef={headingRef} />;
    case "redirecting":
      return context && <RedirectingNotice context={context} headingRef={headingRef} />;
    case "ready":
    case "submitting":
    case "submit-error":
      return context && <ConsentForm {...props} context={context} />;
  }
}

export function ConsentScreen(props: ConsentScreenProps) {
  const { t } = useTranslation();
  // Anti-hameçonnage : dans un cadre intégré, aucun bouton d'autorisation n'est rendu, quel que soit l'état.
  if (props.isFramed) {
    return (
      <AuthCard size="lg">
        <MessageScreen title={t("consent:page.framed")} headingRef={props.headingRef} />
      </AuthCard>
    );
  }
  return (
    <AuthCard size="lg">
      <ScreenBody {...props} />
    </AuthCard>
  );
}

function isFramedWindow(): boolean {
  return window.self !== window.top;
}

export function ConsentPage() {
  const { search } = useLocation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [isFramed] = useState(isFramedWindow);
  const query = useConsentContext(search, !isFramed);
  const decision = useConsentDecision();
  const [readOnly, setReadOnly] = useState(false);
  const [outcome, setOutcome] = useState<SubmitOutcome | null>(null);
  const wasAccepted = useRef(false);
  const context = query.data ?? null;

  const loadState = consentLoadState({
    hasQuery: search.replace(/^\?/, "") !== "",
    isPending: query.isPending,
    hasData: context !== null,
    error: query.error,
  });
  let state: ConsentState = loadState;
  if (loadState === "ready" && context !== null) {
    if (outcome !== null) state = outcome;
    else if (decision.isPending) state = "submitting";
    else state = context.mcpEnabled ? "ready" : "disabled";
  }

  // Focus sur le h1 au montage de chaque écran, puis à chaque changement d'état (lecteur d'écran).
  useEffect(() => {
    headingRef.current?.focus();
  }, [state]);

  // La redirection peut ne pas quitter la page (application locale qui reprend la main) : écran terminal.
  useEffect(() => {
    if (outcome !== "redirecting") return;
    const timer = window.setTimeout(
      () => setOutcome(wasAccepted.current ? "done-accepted" : "done-refused"),
      REDIRECT_FALLBACK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [outcome]);

  function handleDecide(accept: boolean) {
    if (isFramed) return;
    setOutcome(null);
    decision.mutate(
      { accept, readOnly, search },
      {
        onSuccess: ({ redirectTo }) => {
          if (!isSafeRedirectUrl(redirectTo)) {
            setOutcome("submit-error");
            return;
          }
          wasAccepted.current = accept;
          setOutcome("redirecting");
          window.location.assign(redirectTo);
        },
        onError: (error) => setOutcome(consentSubmitFailure(error)),
      },
    );
  }

  return (
    <ConsentScreen
      state={state}
      context={context}
      readOnly={readOnly}
      onReadOnlyChange={setReadOnly}
      onDecide={handleDecide}
      isFramed={isFramed}
      onRetry={() => void query.refetch()}
      onNavigate={(path) => window.location.assign(path)}
      headingRef={headingRef}
    />
  );
}
