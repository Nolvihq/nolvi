import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Bot, Check } from "lucide-react";
import type { McpConnectionDto, McpSettingsDto } from "@kessel/shared";
import { toast } from "@/shared/ui/sonner";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { PageError, SkeletonForm } from "@/shared/ui/page-states";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { cn } from "@/shared/lib/utils";
import { useSession } from "@/shared/lib/use-session";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useMcpConnections, useMcpSettings, useUpdateMcpSettings } from "@/entities/mcp-connection/api";
import { displayClientName } from "@/entities/mcp-connection/consent";
import {
  assistantNameTitle,
  formatConnectionDate,
  lastUsedLabel,
  rightsLabel,
  userCellLabel,
} from "@/entities/mcp-connection/model";
import { RevokeConnectionDialog } from "@/features/revoke-mcp-connection/ui/revoke-connection-dialog";

// SettingsAssistantsPage : page /settings/assistants (05-UI-SPEC S3, D-04, D-05, MCP-04).
// Visible de tous les rôles. Textes en français en dur (U-12). Le serveur reste l'autorité (403, 404).

const ADDRESS_ID = "mcp-server-address";
const SWITCH_ID = "mcp-org-enabled";
const COPIED_FEEDBACK_MS = 2000;
const SKELETON_ROWS = 5;

const INTRO = "Les assistants IA que vous avez autorisés à lire vos données et à préparer des brouillons dans Kessel.";
const CONNECT_HELP =
  "Dans Claude ou ChatGPT, ajoutez un connecteur personnalisé et collez cette adresse. Vous validerez ensuite les droits accordés.";
const API_KEY_HELP = "Pour Claude Code ou un script, utilisez plutôt une clé API.";
const LOCAL_URL_NOTICE =
  "L'URL publique de l'instance pointe vers localhost : Claude et ChatGPT ne pourront pas joindre ce serveur.";
const DISABLED_NOTICE =
  "Les connexions d'assistants sont désactivées pour cette organisation. Les assistants déjà connectés sont refusés tant que le propriétaire ne les réactive pas.";
const SWITCH_HELP =
  "Désactivé, toutes les connexions sont refusées, celles qui existent comme les nouvelles. Ce réglage est indépendant de IA & quotas : l'assistant utilise l'IA de l'utilisateur, pas celle de Kessel.";
const SWITCH_MEMBER_HELP = "Ce réglage est géré par le propriétaire de l'organisation.";
const EMPTY_BODY =
  "Ajoutez Kessel comme connecteur dans votre assistant IA avec l'adresse ci-dessus : il apparaîtra ici une fois autorisé.";
const NAME_LEGEND = "Les noms d'assistants sont déclarés par les applications elles-mêmes : Kessel ne les vérifie pas.";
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
  return (
    <p
      role="status"
      className="mb-6 flex max-w-xl items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{DISABLED_NOTICE}</span>
    </p>
  );
}

// Interrupteur MCP de l'organisation : effet immédiat, sans bouton d'enregistrement (U-04).
// Le Switch reste piloté par la valeur du serveur : en cas d'échec, la requête est rechargée.
export function OrgSwitchCard({ settings, isOwner }: { settings: McpSettingsDto; isOwner: boolean }) {
  const { mutate: update, isPending } = useUpdateMcpSettings();

  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">Connexions de l'organisation</h2>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <Switch
            id={SWITCH_ID}
            checked={settings.enabled}
            onCheckedChange={(checked) => update(checked)}
            disabled={!isOwner || isPending}
            aria-describedby={`${SWITCH_ID}-help`}
          />
          <Label htmlFor={SWITCH_ID}>Autoriser les assistants IA à se connecter</Label>
        </div>
        <p id={`${SWITCH_ID}-help`} className="text-xs text-slate-500">
          {isOwner ? SWITCH_HELP : SWITCH_MEMBER_HELP}
        </p>
      </div>
    </section>
  );
}

function ConnectionsLoadingState({ isOwner }: { isOwner: boolean }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: SKELETON_ROWS }).map((_, index) => (
        <div key={index} className="flex h-11 items-center gap-4 border-b border-slate-100 px-4 last:border-0">
          <Skeleton className="h-4 w-28" />
          {isOwner && <Skeleton className="h-4 w-32" />}
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-28" />
          <Skeleton className="ml-auto h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

function ConnectionsEmptyState() {
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <Bot className="h-10 w-10 text-slate-300" aria-hidden="true" />
      <h3 className="text-base font-semibold text-slate-900">Aucun assistant connecté</h3>
      <p className="max-w-sm text-sm text-slate-500">{EMPTY_BODY}</p>
    </div>
  );
}

interface ConnectionsTableProps {
  connections: McpConnectionDto[];
  isOwner: boolean;
  currentUserId: string;
  onRevoke: (connection: McpConnectionDto) => void;
}

// À 768 px le tableau défile horizontalement : la colonne Actions reste épinglée à droite, avec une ombre qui
// signale le contenu masqué, pour que « Révoquer » reste toujours visible.
const STICKY_ACTIONS_CELL = "sticky right-0 bg-white text-right shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.15)]";

function ConnectionsTable({ connections, isOwner, currentUserId, onRevoke }: ConnectionsTableProps) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Assistant</TableHead>
            {isOwner && <TableHead>Utilisateur</TableHead>}
            <TableHead>Droits</TableHead>
            <TableHead>Connecté le</TableHead>
            <TableHead>Dernière utilisation</TableHead>
            <TableHead className={STICKY_ACTIONS_CELL}>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {connections.map((connection) => {
            const name = displayClientName(connection.clientName);
            const userLabel = userCellLabel(connection, currentUserId);
            return (
              <TableRow key={connection.id} className="h-11 hover:bg-slate-50">
                {/* Nom déclaré par l'application : texte brut assaini (T-05-57), jamais de HTML. */}
                <TableCell
                  className="max-w-[240px] truncate font-semibold text-slate-900"
                  title={assistantNameTitle(connection.clientName)}
                >
                  {name}
                </TableCell>
                {isOwner && (
                  <TableCell className="max-w-[200px] truncate text-slate-700" title={userLabel}>
                    {userLabel}
                  </TableCell>
                )}
                <TableCell>
                  <Badge className="whitespace-nowrap bg-slate-100 text-slate-700">{rightsLabel(connection.readOnly)}</Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums text-slate-600">
                  {formatConnectionDate(connection.createdAt)}
                </TableCell>
                <TableCell
                  className={cn(
                    "whitespace-nowrap tabular-nums",
                    connection.lastUsedAt === null ? "text-slate-500" : "text-slate-600",
                  )}
                >
                  {lastUsedLabel(connection.lastUsedAt)}
                </TableCell>
                <TableCell className={STICKY_ACTIONS_CELL}>
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                    aria-label={`Révoquer la connexion ${name}`}
                    onClick={() => onRevoke(connection)}
                  >
                    Révoquer
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

// Section « Connexions » : composant d'affichage pur (états passés en props) pour le rendu statique en test.
export function ConnectionsSection({
  connections,
  isPending,
  isError,
  isOwner,
  currentUserId,
  onRetry,
  onRevoke,
}: ConnectionsSectionProps) {
  function renderBody() {
    if (isPending) return <ConnectionsLoadingState isOwner={isOwner} />;
    if (isError || !connections) {
      return <PageError onRetry={onRetry} heading="Impossible de charger les connexions." />;
    }
    if (connections.length === 0) return <ConnectionsEmptyState />;
    return (
      <ConnectionsTable connections={connections} isOwner={isOwner} currentUserId={currentUserId} onRevoke={onRevoke} />
    );
  }

  const showLegend = !isPending && !isError && connections !== undefined && connections.length > 0;

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold text-slate-900">Connexions</h2>
        <p className="mt-1 text-sm text-slate-500">
          {isOwner ? "Toutes les connexions de l'organisation." : "Vos connexions."}
        </p>
      </div>
      <TableContainer>{renderBody()}</TableContainer>
      {showLegend && <p className="text-xs text-slate-500">{NAME_LEGEND}</p>}
    </section>
  );
}

export function SettingsAssistantsPage() {
  const { isOwner } = useIsOwner();
  const { data: session } = useSession();
  const settings = useMcpSettings();
  const connections = useMcpConnections();
  const [revokeTarget, setRevokeTarget] = useState<McpConnectionDto | null>(null);
  const currentUserId = session?.user.id ?? "";

  function renderSettingsCards() {
    if (settings.isPending) return <SkeletonForm fields={1} />;
    if (settings.isError) return <PageError onRetry={() => void settings.refetch()} />;
    return (
      <>
        <ConnectCard settings={settings.data} />
        <OrgSwitchCard settings={settings.data} isOwner={isOwner} />
      </>
    );
  }

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Assistants connectés</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">{INTRO}</p>
      </header>

      {settings.data?.enabled === false && <McpDisabledNotice />}

      <div className="flex flex-col gap-6">
        {renderSettingsCards()}
        <ConnectionsSection
          connections={connections.data}
          isPending={connections.isPending}
          isError={connections.isError}
          isOwner={isOwner}
          currentUserId={currentUserId}
          onRetry={() => void connections.refetch()}
          onRevoke={setRevokeTarget}
        />
      </div>

      <RevokeConnectionDialog
        target={revokeTarget}
        currentUserId={currentUserId}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
      />
    </div>
  );
}
