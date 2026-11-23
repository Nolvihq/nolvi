import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Check } from "lucide-react";
import type { McpConnectionDto, McpSettingsDto } from "@kessel/shared";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { PageError, SkeletonForm } from "@/shared/ui/page-states";
import { useMcpSettings } from "@/entities/mcp-connection/api";

// SettingsAssistantsPage : page /settings/assistants (05-UI-SPEC S3, D-04, D-05, MCP-04).
// Visible de tous les rôles. Textes en français en dur (U-12). Le serveur reste l'autorité (403, 404).

const ADDRESS_ID = "mcp-server-address";
const COPIED_FEEDBACK_MS = 2000;

const INTRO = "Les assistants IA que vous avez autorisés à lire vos données et à préparer des brouillons dans Kessel.";
const CONNECT_HELP =
  "Dans Claude ou ChatGPT, ajoutez un connecteur personnalisé et collez cette adresse. Vous validerez ensuite les droits accordés.";
const API_KEY_HELP = "Pour Claude Code ou un script, utilisez plutôt une clé API.";
const LOCAL_URL_NOTICE =
  "L'URL publique de l'instance pointe vers localhost : Claude et ChatGPT ne pourront pas joindre ce serveur.";
const COPY_SUCCESS = "Adresse copiée.";
const COPY_FAILURE = "Copie impossible. Sélectionnez l'adresse et copiez-la.";

// Copie via la Clipboard API. Renvoie false si indisponible ou refusée (contexte non sécurisé, permissions).
async function tryCopy(text: string): Promise<boolean> {
  if (!navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function ConnectCard({ settings }: { settings: McpSettingsDto }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isCopied, setIsCopied] = useState(false);

  // Retour du bouton à « Copier » après 2 s ; le minuteur est nettoyé au démontage et à chaque nouvelle copie.
  useEffect(() => {
    if (!isCopied) return;
    const timer = window.setTimeout(() => setIsCopied(false), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [isCopied]);

  async function handleCopy() {
    if (await tryCopy(settings.url)) {
      setIsCopied(true);
      toast.success(COPY_SUCCESS);
      return;
    }
    // Le champ reste sélectionnable : on le sélectionne pour que l'utilisateur copie à la main.
    inputRef.current?.select();
    toast.error(COPY_FAILURE);
  }

  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">Connecter un assistant</h2>

      <div className="flex flex-col gap-2">
        <Label htmlFor={ADDRESS_ID}>Adresse du serveur</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          {/* L'adresse vient de l'API : le web ne la compose jamais (T-05-59). */}
          <Input
            ref={inputRef}
            id={ADDRESS_ID}
            readOnly
            value={settings.url}
            onFocus={(event) => event.currentTarget.select()}
            className="min-w-0 font-mono text-xs"
          />
          <Button type="button" variant="outline" size="sm" className="h-10 shrink-0" onClick={() => void handleCopy()}>
            {isCopied && <Check className="mr-1 h-4 w-4" aria-hidden="true" />}
            {isCopied ? "Copiée" : "Copier"}
          </Button>
        </div>
      </div>

      {settings.publicUrlIsLocal && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{LOCAL_URL_NOTICE}</span>
        </p>
      )}

      <p className="text-xs text-slate-500">{CONNECT_HELP}</p>
      <p className="text-xs text-slate-500">
        {API_KEY_HELP}{" "}
        <Link to="/settings/api" className="text-slate-900 underline underline-offset-2">
          Clés API
        </Link>
      </p>
    </section>
  );
}

export function SettingsAssistantsPage() {
  const settings = useMcpSettings();

  function renderCards() {
    if (settings.isPending) return <SkeletonForm fields={1} />;
    if (settings.isError) return <PageError onRetry={() => void settings.refetch()} />;
    return <ConnectCard settings={settings.data} />;
  }

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Assistants connectés</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">{INTRO}</p>
      </header>
      <div className="flex flex-col gap-6">{renderCards()}</div>
    </div>
  );
}

export interface ConnectionsSectionProps {
  connections: McpConnectionDto[] | undefined;
  isPending: boolean;
  isError: boolean;
  isOwner: boolean;
  currentUserId: string;
  onRetry: () => void;
  onRevoke: (connection: McpConnectionDto) => void;
}

export function McpDisabledNotice() {
  return null;
}

export function OrgSwitchCard(_props: { settings: McpSettingsDto; isOwner: boolean }) {
  return null;
}

export function ConnectionsSection(_props: ConnectionsSectionProps) {
  return null;
}
