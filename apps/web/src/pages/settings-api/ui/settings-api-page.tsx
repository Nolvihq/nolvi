import { useState } from "react";
import { Activity, Globe, Key } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/shared/ui/tabs";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { PageError } from "@/shared/ui/page-states";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { useApiKeys } from "@/entities/api-key/api";
import { API_KEY_STATUS_META, getKeyStatus } from "@/entities/api-key/model";
import type { ApiKeyDto } from "@/entities/api-key/model";
import { useWebhookEndpoints, useToggleEndpoint } from "@/entities/webhook-endpoint/api";
import type { WebhookEndpointDto } from "@/entities/webhook-endpoint/model";
import { useWebhookDeliveries, useReplayDelivery } from "@/entities/webhook-delivery/api";
import { DELIVERY_STATUS_META } from "@/entities/webhook-delivery/model";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { useSessionRole } from "@/shared/lib/use-session-role";
import { EM_DASH, formatDate, formatDateTime } from "@/shared/lib/format";
import { GenerateKeyDialog } from "@/features/generate-api-key/ui/generate-key-dialog";
import { RevokeKeyDialog } from "@/features/revoke-api-key/ui/revoke-key-dialog";
import { AddEndpointDialog } from "@/features/add-webhook-endpoint/ui/add-endpoint-dialog";
import { DeleteEndpointDialog } from "@/features/delete-webhook-endpoint/ui/delete-endpoint-dialog";

// SettingsApiPage — page Settings → API & Webhooks (API-01/03/05 UI, API-06 viewer gating).
// Structure FSD couche `pages`. 3 onglets : Clés API / Endpoints / Livraisons.
// isViewer = rôle membre lu via useSessionRole — UI gating défense en profondeur uniquement
// (le RolesGuard serveur est l'autorité — T-5-ui-viewer).

const SKELETON_ROWS = 5;

// ─── Panel 1: Clés API ────────────────────────────────────────────────────────

// Pastille d'une clé historique sans utilisateur (D-02, U-09) : tooltip pour la souris, sr-only pour les lecteurs d'écran.
function McpReadOnlyBadge() {
  const { t } = useTranslation();
  const hint = t("settings-api:keys.mcp_read_only_hint");
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge tabIndex={0} className="bg-slate-100 text-slate-700">
            {t("settings-api:keys.mcp_read_only_label")}
            <span className="sr-only">{hint}</span>
          </Badge>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{hint}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

interface ApiKeysPanelProps {
  isViewer: boolean;
}

function ApiKeysPanel({ isViewer }: ApiKeysPanelProps) {
  const { t } = useTranslation();
  const { data: keys, isPending, isError, refetch } = useApiKeys();
  const [generateOpen, setGenerateOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyDto | null>(null);

  return (
    <section className="mt-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">{t("settings-api:keys.title")}</h2>
        <Button onClick={() => setGenerateOpen(true)} disabled={isViewer}>
          {t("settings-api:keys.generate")}
        </Button>
      </div>

      <TableContainer>
        {isPending ? (
          <KeysLoadingState />
        ) : isError ? (
          <PageError onRetry={() => refetch()} />
        ) : !keys || keys.length === 0 ? (
          <EmptyState
            icon={<Key className="h-10 w-10 text-slate-300" />}
            heading={t("settings-api:keys.empty_title")}
            body={t("settings-api:keys.empty_body")}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("settings-api:keys.col_name")}</TableHead>
                <TableHead>{t("settings-api:keys.col_prefix")}</TableHead>
                <TableHead>{t("settings-api:keys.col_created")}</TableHead>
                <TableHead>{t("settings-api:table.status")}</TableHead>
                <TableHead className="text-right">{t("settings-api:table.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((key) => {
                const status = getKeyStatus(key);
                const meta = API_KEY_STATUS_META[status];
                return (
                  <TableRow key={key.id} className="h-11 hover:bg-slate-50">
                    <TableCell className="font-medium text-slate-900">
                      <div className="flex flex-wrap items-center gap-2">
                        {key.name}
                        {!key.linkedToUser && <McpReadOnlyBadge />}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-slate-500">{key.prefix}</TableCell>
                    <TableCell className="text-slate-500">{formatDate(key.createdAt)}</TableCell>
                    <TableCell>
                      <Badge className={meta.className}>{meta.label}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {!isViewer && status === "active" && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                          onClick={() => setRevokeTarget(key)}
                        >
                          {t("settings-api:keys.revoke")}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </TableContainer>

      <GenerateKeyDialog open={generateOpen} onOpenChange={setGenerateOpen} />
      <RevokeKeyDialog
        apiKey={revokeTarget}
        onOpenChange={(open) => { if (!open) setRevokeTarget(null); }}
      />
    </section>
  );
}

// ─── Panel 2: Endpoints Webhook ───────────────────────────────────────────────

interface EndpointsPanelProps {
  isViewer: boolean;
}

function EndpointsPanel({ isViewer }: EndpointsPanelProps) {
  const { t } = useTranslation();
  const { data: endpoints, isPending, isError, refetch } = useWebhookEndpoints();
  const { mutate: toggleEndpoint } = useToggleEndpoint();
  const [addOpen, setAddOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WebhookEndpointDto | null>(null);

  return (
    <section className="mt-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">{t("settings-api:webhooks.title")}</h2>
        <Button onClick={() => setAddOpen(true)} disabled={isViewer}>
          {t("settings-api:webhooks.add")}
        </Button>
      </div>

      <TableContainer>
        {isPending ? (
          <EndpointsLoadingState />
        ) : isError ? (
          <PageError onRetry={() => refetch()} />
        ) : !endpoints || endpoints.length === 0 ? (
          <EmptyState
            icon={<Globe className="h-10 w-10 text-slate-300" />}
            heading={t("settings-api:webhooks.empty_title")}
            body={t("settings-api:webhooks.empty_body")}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("settings-api:webhooks.col_url")}</TableHead>
                <TableHead>{t("settings-api:webhooks.col_events")}</TableHead>
                <TableHead>{t("settings-api:table.status")}</TableHead>
                <TableHead className="text-right">{t("settings-api:table.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {endpoints.map((ep) => (
                <TableRow key={ep.id} className="h-11 hover:bg-slate-50">
                  <TableCell className="max-w-xs truncate font-mono text-xs text-slate-700">
                    {ep.url}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {(ep.events as string[]).map((evt) => (
                        <span
                          key={evt}
                          className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600"
                        >
                          {evt}
                        </span>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={ep.active}
                      disabled={isViewer}
                      aria-label={ep.active ? t("settings-api:webhooks.active_label") : t("settings-api:webhooks.inactive_label")}
                      onCheckedChange={(active) => toggleEndpoint({ id: ep.id, active })}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    {!isViewer && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                        onClick={() => setDeleteTarget(ep)}
                      >
                        {t("settings-api:webhooks.delete")}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TableContainer>

      <AddEndpointDialog open={addOpen} onOpenChange={setAddOpen} />
      <DeleteEndpointDialog
        endpoint={deleteTarget}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
      />
    </section>
  );
}

// ─── Panel 3: Livraisons ──────────────────────────────────────────────────────

interface DeliveriesPanelProps {
  isViewer: boolean;
}

function DeliveriesPanel({ isViewer }: DeliveriesPanelProps) {
  const { t } = useTranslation();
  const { data: deliveries, isPending, isError, refetch } = useWebhookDeliveries();
  const { mutate: replay, isPending: isReplaying, variables: replayingId } = useReplayDelivery();

  return (
    <section className="mt-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">{t("settings-api:deliveries.title")}</h2>
      </div>

      <TableContainer>
        {isPending ? (
          <DeliveriesLoadingState />
        ) : isError ? (
          <PageError onRetry={() => refetch()} />
        ) : !deliveries || deliveries.length === 0 ? (
          <EmptyState
            icon={<Activity className="h-10 w-10 text-slate-300" />}
            heading={t("settings-api:deliveries.empty_title")}
            body={t("settings-api:deliveries.empty_body")}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("settings-api:deliveries.col_event")}</TableHead>
                <TableHead>{t("settings-api:deliveries.col_endpoint")}</TableHead>
                <TableHead>{t("settings-api:table.status")}</TableHead>
                <TableHead>{t("settings-api:deliveries.col_http_code")}</TableHead>
                <TableHead>{t("settings-api:deliveries.col_timestamp")}</TableHead>
                {!isViewer && <TableHead className="text-right">{t("settings-api:table.actions")}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {deliveries.map((delivery) => {
                const statusMeta = DELIVERY_STATUS_META[delivery.status];
                const isThisReplaying = isReplaying && replayingId === delivery.id;
                return (
                  <TableRow key={delivery.id} className="h-11 hover:bg-slate-50">
                    <TableCell className="font-mono text-xs text-slate-700">
                      {delivery.event}
                    </TableCell>
                    <TableCell className="max-w-[180px] truncate text-xs text-slate-500">
                      {delivery.webhookEndpointId}
                    </TableCell>
                    <TableCell>
                      <Badge className={statusMeta.className}>{statusMeta.label}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-slate-600">
                      {delivery.responseCode ?? EM_DASH}
                    </TableCell>
                    <TableCell className="text-xs text-slate-500">
                      {formatDateTime(delivery.deliveredAt ?? delivery.createdAt)}
                    </TableCell>
                    {!isViewer && (
                      <TableCell className="text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          className="text-xs"
                          disabled={isThisReplaying}
                          onClick={() => replay(delivery.id)}
                        >
                          {isThisReplaying ? t("settings-api:deliveries.replaying") : t("settings-api:deliveries.replay")}
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </TableContainer>
    </section>
  );
}

// ─── Shared loading / empty / error states ────────────────────────────────────

function KeysLoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <div key={i} className="flex h-11 items-center gap-4 border-b border-slate-100 px-4 last:border-0">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-16" />
          <Skeleton className="ml-auto h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

function EndpointsLoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <div key={i} className="flex h-11 items-center gap-4 border-b border-slate-100 px-4 last:border-0">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-10" />
          <Skeleton className="ml-auto h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

function DeliveriesLoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <div key={i} className="flex h-11 items-center gap-4 border-b border-slate-100 px-4 last:border-0">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 w-10" />
          <Skeleton className="h-4 w-28" />
          <Skeleton className="ml-auto h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

interface EmptyStateProps {
  icon: React.ReactNode;
  heading: string;
  body: string;
}

function EmptyState({ icon, heading, body }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      {icon}
      <h2 className="text-base font-semibold text-slate-900">{heading}</h2>
      <p className="max-w-sm text-sm text-slate-500">{body}</p>
    </div>
  );
}

// ─── Page root ────────────────────────────────────────────────────────────────

export function SettingsApiPage() {
  const { t } = useTranslation();
  const { isViewer } = useSessionRole();

  return (
    <div>
      <header className="mb-8 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("settings-api:page.title")}</h1>
      </header>

      <Tabs defaultValue="keys">
        <TabsList>
          <TabsTrigger value="keys">{t("settings-api:page.tab_keys")}</TabsTrigger>
          <TabsTrigger value="webhooks">{t("settings-api:page.tab_endpoints")}</TabsTrigger>
          <TabsTrigger value="deliveries">{t("settings-api:page.tab_deliveries")}</TabsTrigger>
        </TabsList>

        <TabsContent value="keys">
          <ApiKeysPanel isViewer={isViewer} />
        </TabsContent>

        <TabsContent value="webhooks">
          <EndpointsPanel isViewer={isViewer} />
        </TabsContent>

        <TabsContent value="deliveries">
          <DeliveriesPanel isViewer={isViewer} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
