import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { Ban, Eye, Loader2, PenLine, type LucideIcon } from "lucide-react";
import type { McpConsentContextDto } from "@kessel/shared";
import { useConsentContext, useConsentDecision } from "@/entities/mcp-connection/api";
import {
  consentRights,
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
import { Skeleton } from "@/shared/ui/skeleton";

// Écran de consentement OAuth d'un assistant IA (MCP-04, UI-SPEC S1, D-01, D-02, D-03, D-11).
// `ConsentScreen` est pur (aucun hook de données ni de routeur) pour pouvoir être rendu en HTML statique en test ;
// `ConsentPage` lit les hooks. Le nom de l'application est une déclaration non vérifiée : texte brut, jamais de
// HTML, de logo ni de lien issu de l'application ; l'hôte de retour est la seule donnée de confiance affichée.

const TITLE_CLASS = "break-words text-xl font-semibold tracking-tight text-slate-900 outline-none";
const LINK_CLASS = "text-slate-900 underline underline-offset-2";
const SETTINGS_ASSISTANTS_PATH = "/settings/assistants";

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
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only" role="status">
        Chargement de la demande…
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
  const rights = consentRights(context.role, context.requestedWrite);
  const isReadOnly = rights.readOnlyForced || readOnly;
  const isBusy = state === "submitting";
  const host = redirectHost(context.redirectUri);
  const helpText = rights.forcedReason ?? "L'assistant pourra consulter vos données, sans rien créer ni modifier.";

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1} className={TITLE_CLASS}>
        Autoriser {displayClientName(context.clientName)} à accéder à Kessel ?
      </h1>
      <p className="mt-1 text-xs text-slate-500">Nom déclaré par l'application, non vérifié par Kessel.</p>

      <dl className="mt-6 flex flex-col gap-2">
        <DefinitionRow term="Retour vers">
          <span className="break-all font-mono text-xs">{host ?? context.redirectUri}</span>
        </DefinitionRow>
        <DefinitionRow term="Organisation">{context.orgName}</DefinitionRow>
        <DefinitionRow term="Votre rôle">{roleLabel(context.role)}</DefinitionRow>
      </dl>

      <h2 className="mt-6 text-sm font-semibold text-slate-900">Cet assistant pourra</h2>
      <ul aria-live="polite" className="mt-2 flex flex-col gap-2">
        <RightRow icon={Eye} text={rights.readRight} />
        {!isReadOnly && rights.writeRights.map((text) => <RightRow key={text} icon={PenLine} text={text} />)}
      </ul>

      <h2 className="mt-6 text-sm font-semibold text-slate-900">Cet assistant ne pourra jamais</h2>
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
          <Label htmlFor="consent-read-only">Lecture seule</Label>
          <p id="consent-read-only-help" className="text-xs text-slate-500">
            {helpText}
          </p>
        </div>
      </div>

      <p className="mt-6 text-xs text-slate-500">
        Vous pourrez révoquer cet accès à tout moment dans{" "}
        <a href={SETTINGS_ASSISTANTS_PATH} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          Assistants connectés
        </a>
        .
      </p>

      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="outline"
          className="w-full sm:w-auto"
          disabled={isBusy}
          onClick={() => onDecide(false)}
        >
          Refuser
        </Button>
        <Button
          type="button"
          className="w-full sm:w-auto"
          disabled={isBusy}
          aria-busy={isBusy}
          onClick={() => onDecide(true)}
        >
          {isBusy ? "Autorisation…" : "Autoriser"}
        </Button>
      </div>
    </>
  );
}

function RedirectingNotice({ context, headingRef }: Pick<ConsentFormProps, "context" | "headingRef">) {
  const host = redirectHost(context.redirectUri) ?? context.redirectUri;
  return (
    <div role="status" className="flex items-center gap-2">
      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-slate-500" aria-hidden="true" />
      <h1 ref={headingRef} tabIndex={-1} className="break-words text-sm text-slate-900 outline-none">
        Retour vers <span className="break-all font-mono text-xs">{host}</span>…
      </h1>
    </div>
  );
}

export function ConsentScreen(props: ConsentScreenProps) {
  const { state, context, headingRef } = props;
  return (
    <AuthCard size="lg">
      {state === "loading" && <ConsentSkeleton />}
      {context !== null && (state === "ready" || state === "submitting") && (
        <ConsentForm {...props} context={context} />
      )}
      {context !== null && state === "redirecting" && <RedirectingNotice context={context} headingRef={headingRef} />}
    </AuthCard>
  );
}

export function ConsentPage() {
  const { search } = useLocation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const query = useConsentContext(search);
  const decision = useConsentDecision();
  const [readOnly, setReadOnly] = useState(false);
  const [isRedirecting, setIsRedirecting] = useState(false);
  const context = query.data ?? null;

  let state: ConsentState = "ready";
  if (query.isPending) state = "loading";
  else if (context === null) state = "network-error";
  else if (isRedirecting) state = "redirecting";
  else if (decision.isPending) state = "submitting";

  // Focus sur le h1 au montage de chaque écran, puis à chaque changement d'état (lecteur d'écran).
  useEffect(() => {
    headingRef.current?.focus();
  }, [state]);

  function handleDecide(accept: boolean) {
    decision.mutate(
      { accept, readOnly, search },
      {
        onSuccess: ({ redirectTo }) => {
          if (!isSafeRedirectUrl(redirectTo)) return;
          setIsRedirecting(true);
          window.location.assign(redirectTo);
        },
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
      headingRef={headingRef}
    />
  );
}
