import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Circle, Loader2 } from "lucide-react";
import type { OrgExportListDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { toast } from "@/shared/ui/sonner";
import { cn } from "@/shared/lib/utils";
import { useSignOut } from "@/shared/lib/use-session";
import { exportDownloadHref, useRequestExport } from "@/entities/org-exports/api";
import { isExportInProgressError, requestExportErrorMessage } from "@/entities/org-exports/model";
import { refreshOrgExports, useDeleteOrg } from "../api";
import {
  canConfirmDeletion,
  createSubmitGuard,
  deletionErrorView,
  exportPrerequisiteView,
  type DeletionErrorView,
  type ExportPrerequisiteView,
} from "../model";

// Dialogue de suppression de l'organisation et du compte (RGPD-02, D-16 à D-18, U-19, 04-UI-SPEC Surface 8).
// Quatre prérequis visibles en même temps : export téléchargé (preuve : `deletionExportReady` de l'API, jamais
// une case), conservation des factures, mot de passe, nom de l'organisation. Le serveur revalide tout.
// Dialogue modal à champs de saisie (pas de confirmation à deux boutons).

const LOGIN_AFTER_DELETION = "/login?deleted=1";

// Lien authentifié par cookie, stylé comme `Button` `outline` `sm` (`buttonVariants` n'est pas exporté).
const DOWNLOAD_LINK_CLASS = cn(
  "inline-flex h-9 items-center justify-center whitespace-nowrap rounded-md border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900",
  "transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
);

// Une ligne de prérequis : icône ET texte d'état (la couleur ne porte jamais seule le sens).
function Prerequisite({ met, children }: { met: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  const Icon = met ? CheckCircle2 : Circle;
  return (
    <div className="flex items-start gap-2">
      <Icon
        className={cn("mt-0.5 h-4 w-4 shrink-0", met ? "text-green-600" : "text-slate-400")}
        aria-hidden="true"
      />
      <span className="sr-only">{met ? t("settings-data:delete.dialog.done") : t("settings-data:delete.dialog.todo")}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

interface ExportLineProps {
  view: ExportPrerequisiteView;
  busy: boolean;
}

function ExportLine({ view, busy }: ExportLineProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { mutate: requestExport, isPending: isRequesting } = useRequestExport();
  const [downloadStarted, setDownloadStarted] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  function handleRequest() {
    requestExport(undefined, {
      onError: (error) => {
        // 409 EXPORT_IN_PROGRESS : même état que « en préparation », la liste est relue par le hook.
        if (!isExportInProgressError(error)) toast.error(requestExportErrorMessage());
      },
    });
  }

  function handleRefresh() {
    setIsRefreshing(true);
    void refreshOrgExports(queryClient).finally(() => setIsRefreshing(false));
  }

  if (view.state === "downloaded") {
    return (
      <p className="text-sm text-slate-900">
        {view.downloadedOn
          ? t("settings-data:delete.dialog.export_downloaded_on", { date: view.downloadedOn })
          : t("settings-data:delete.dialog.export_downloaded")}
      </p>
    );
  }

  if (view.state === "preparing" || isRequesting) {
    return (
      <p className="flex items-center gap-2 text-sm text-slate-700">
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <span>{t("settings-data:delete.dialog.export_pending")}</span>
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-slate-900">{t("settings-data:delete.dialog.export_todo")}</p>
      <div className="flex flex-wrap items-center gap-2">
        {view.state === "ready" && view.downloadId ? (
          <a
            href={exportDownloadHref(view.downloadId)}
            download
            className={DOWNLOAD_LINK_CLASS}
            onClick={() => setDownloadStarted(true)}
          >
            {t("settings-data:delete.dialog.download")}
          </a>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={handleRequest} disabled={busy}>
            {t("settings-data:delete.dialog.prepare")}
          </Button>
        )}
        {downloadStarted && (
          <Button type="button" variant="outline" size="sm" onClick={handleRefresh} disabled={busy || isRefreshing}>
            {isRefreshing ? t("settings-data:delete.dialog.refreshing") : t("settings-data:delete.dialog.refresh")}
          </Button>
        )}
      </div>
      {downloadStarted && <p className="text-xs text-slate-500">{t("settings-data:delete.dialog.refresh_hint")}</p>}
    </div>
  );
}

interface PasswordFieldProps {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
}

function PasswordField({ value, onChange, disabled, error, inputRef }: PasswordFieldProps) {
  const { t } = useTranslation();
  const errorId = useId();
  return (
    <Prerequisite met={value.length > 0}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="delete-org-password">{t("settings-data:delete.dialog.password")}</Label>
        <Input
          id="delete-org-password"
          ref={inputRef}
          type="password"
          autoComplete="current-password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          className={cn(error && "border-red-400")}
        />
        {error && (
          <p id={errorId} role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
      </div>
    </Prerequisite>
  );
}

interface NameFieldProps {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  orgName: string;
}

function NameField({ value, onChange, disabled, orgName }: NameFieldProps) {
  const { t } = useTranslation();
  return (
    <Prerequisite met={orgName.length > 0 && value === orgName}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="delete-org-name" className="break-words">
          {t("settings-data:delete.dialog.name_label", { name: orgName })}
        </Label>
        <Input
          id="delete-org-name"
          type="text"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
      </div>
    </Prerequisite>
  );
}

interface DeleteOrgDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgName: string;
  list: OrgExportListDto;
  // Le bouton d'ouverture est le déclencheur Radix : à la fermeture (Échap, Conserver, croix), le focus y revient.
  trigger: ReactNode;
}

export function DeleteOrgDialog({ open, onOpenChange, orgName, list, trigger }: DeleteOrgDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const signOut = useSignOut();
  const { mutate: deleteOrg, isPending, reset: resetDeletion } = useDeleteOrg();
  const introId = useId();
  const alertId = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const submitGuard = useRef(createSubmitGuard());
  const [redirecting, setRedirecting] = useState(false);
  const [keepInvoices, setKeepInvoices] = useState(false);
  const [password, setPassword] = useState("");
  const [typedName, setTypedName] = useState("");
  const [error, setError] = useState<DeletionErrorView | null>(null);

  const busy = isPending || redirecting;
  const exportView = exportPrerequisiteView(list);
  const canDelete = canConfirmDeletion({
    exportReady: exportView.satisfied,
    keepInvoices,
    password,
    typedName,
    orgName,
    pending: busy,
  });
  const passwordError = error?.field === "password" ? error.message : null;
  const generalError = error && error.field === null ? error.message : null;

  // `refetchOnWindowFocus` est désactivé : l'état de l'export est relu à l'ouverture (téléchargement fait avant).
  useEffect(() => {
    if (open) void refreshOrgExports(queryClient);
  }, [open, queryClient]);

  // Après un refus de mot de passe, le focus revient sur le champ (réactivé une fois la requête terminée).
  useEffect(() => {
    if (passwordError && !busy) passwordRef.current?.focus();
  }, [passwordError, busy]);

  function handleOpenChange(next: boolean) {
    if (busy) return;
    if (!next) {
      // Le mot de passe est la variable de la mutation : l'état d'échec ne reste pas en mémoire après la fermeture.
      resetDeletion();
      setKeepInvoices(false);
      setPassword("");
      setTypedName("");
      setError(null);
    }
    onOpenChange(next);
  }

  async function leave() {
    try {
      await signOut();
    } catch {
      // La session est déjà détruite avec le compte : la redirection reste la seule suite possible.
    }
    window.location.replace(LOGIN_AFTER_DELETION);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canDelete || !submitGuard.current.tryAcquire()) return;
    setError(null);
    deleteOrg(
      { password, orgName: typedName, keepInvoices },
      {
        onSuccess: () => {
          setRedirecting(true);
          void leave();
        },
        onError: (failure) => {
          submitGuard.current.release();
          setError(deletionErrorView(failure));
        },
      },
    );
  }

  const preventWhileBusy = (event: Event) => {
    if (busy) event.preventDefault();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent aria-describedby={introId} onEscapeKeyDown={preventWhileBusy} onInteractOutside={preventWhileBusy}>
        <DialogHeader>
          <DialogTitle className="break-words">{t("settings-data:delete.dialog.title", { name: orgName })}</DialogTitle>
          <p id={introId} className="text-sm text-slate-600">
            {t("settings-data:delete.dialog.intro")}
          </p>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <Prerequisite met={exportView.satisfied}>
            <ExportLine view={exportView} busy={busy} />
          </Prerequisite>

          <Prerequisite met={keepInvoices}>
            <div className="flex items-start gap-2">
              <Checkbox
                id="delete-org-keep-invoices"
                checked={keepInvoices}
                onCheckedChange={setKeepInvoices}
                disabled={busy}
              />
              <Label htmlFor="delete-org-keep-invoices" className="font-normal">
                {t("settings-data:delete.dialog.keep_invoices")}
              </Label>
            </div>
          </Prerequisite>

          <PasswordField
            value={password}
            onChange={setPassword}
            disabled={busy}
            error={passwordError}
            inputRef={passwordRef}
          />
          <NameField value={typedName} onChange={setTypedName} disabled={busy} orgName={orgName} />

          {generalError && (
            <p id={alertId} role="alert" className="text-sm text-red-600">
              {generalError}
            </p>
          )}

          <DialogFooter className="mt-2">
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={busy}>
              {t("settings-data:delete.dialog.keep")}
            </Button>
            <Button
              type="submit"
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={!canDelete}
              aria-describedby={generalError ? alertId : undefined}
            >
              {busy ? t("settings-data:delete.dialog.deleting") : t("settings-data:delete.dialog.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
