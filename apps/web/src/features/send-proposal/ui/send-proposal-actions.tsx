import { useState } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "@/shared/i18n";
import { Copy, Download, Link as LinkIcon, RotateCcw, Send } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/shared/ui/popover";
import { toast } from "@/shared/ui/sonner";
import { ApiError } from "@/shared/api/client";
import type { ProposalStatus } from "@nolvi/shared";
import { useReopenProposal, useSendProposal, downloadSignedPdf } from "@/entities/proposal/api";

// Feature send-proposal (DELIV-01/03) — actions du header éditeur, à GAUCHE de "Exporter PDF".
// 05-UI-SPEC §Send Flow + §Layout Dashboard side. Rendu conditionnel par statut :
//   - DRAFT  : "Envoyer" (primaire) -> flush autosave -> POST send -> copie l'url dans le presse-papiers
//              -> toast "Lien copié". Fallback (Clipboard indisponible) : Popover avec l'url en lecture
//              seule + bouton copie (jamais d'échec silencieux).
//   - SENT/SIGNED : "Copier le lien client" (outline) -> re-send (idempotent, MÊME lien) -> re-copie.
//   - SENT   : en plus "Rouvrir en brouillon" (outline, confirmé) -> POST reopen : le lien client est annulé.
//   - SIGNED : en plus "Télécharger le PDF signé" (outline) -> downloadSignedPdf.
//
// Sécurité (T-5-web-token) : l'url/token n'est JAMAIS loggé (pas de console.*) ; copié uniquement dans
// le presse-papiers ou affiché dans l'Input de secours pour copie manuelle.

// Slugifie le titre pour le filename du PDF signé (<préfixe>-<slug>-<suffixe>.pdf) — même règle que l'export.
function slugify(title: string, fallback: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? fallback : slug;
}

// Copie via la Clipboard API. Renvoie false si indisponible/refusée (contexte non sécurisé, permissions)
// -> l'appelant bascule sur le fallback Popover. N'absorbe jamais l'erreur en silence.
async function tryCopy(text: string): Promise<boolean> {
  if (!navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function readMessage(body: unknown): string | null {
  const message = typeof body === "object" && body !== null ? (body as { message?: unknown }).message : null;
  return typeof message === "string" && message !== "" ? message : null;
}

interface SendProposalActionsProps {
  proposalId: string;
  status: ProposalStatus;
  title: string;
  // Flush de l'autosave en attente — garantit que le client ne voit jamais d'edits non persistés
  // (T-5-web-stale, même règle que l'export PDF Phase 3).
  flush: () => Promise<void>;
  // id d'un avertissement affiché (ex. D-03) à relier au bouton d'envoi ; sans effet sur son comportement.
  describedBy?: string;
}

export function SendProposalActions({
  proposalId,
  status,
  title,
  flush,
  describedBy,
}: SendProposalActionsProps) {
  const { t } = useTranslation();
  const send = useSendProposal(proposalId);
  // url du fallback : non null quand la copie clipboard a échoué -> on ouvre un Popover de copie manuelle.
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  // Envoi/copie : flush -> POST send -> { url } -> clipboard. En cas de re-send (SENT/SIGNED), l'url
  // peut être null (le token clair n'est plus connu serveur) ; on le signale alors via le fallback
  // n'est pas possible — mais le serveur renvoie l'url stable au premier send et à chaque re-send tant
  // que le token est régénérable. Ici : url null + SENT/SIGNED => on informe que le lien existe déjà.
  const sendAndCopy = async () => {
    await flush();
    let result;
    try {
      result = await send.mutateAsync();
    } catch (error) {
      // 409 : des lignes du devis restent à vérifier ; le serveur dit combien, dans la langue de l'utilisateur.
      const serverMessage = error instanceof ApiError && error.status === 409 ? readMessage(error.body) : null;
      toast.error(serverMessage ?? t("proposal-editor:send.error"));
      return;
    }
    const url = result.url;
    if (!url) {
      // Re-send idempotent sans token clair : impossible de re-copier le lien exact côté serveur v0.
      // On reste honnête (pas de fausse confirmation) et on invite à régénérer si besoin.
      toast.error(t("proposal-editor:send.error"));
      return;
    }
    const copied = await tryCopy(url);
    if (copied) {
      toast.success(t("proposal-editor:send.copied"));
    } else {
      // Fallback Clipboard indisponible : surface l'url dans un Popover lecture seule (copie manuelle).
      setFallbackUrl(url);
    }
  };

  const handleDownloadSigned = async () => {
    setDownloading(true);
    try {
      // Nom de fichier dans la langue active, résolu au clic.
      const prefix = i18n.t("proposal-editor:export.file_prefix");
      const suffix = i18n.t("proposal-editor:send.file_signed_suffix");
      await downloadSignedPdf(proposalId, `${prefix}-${slugify(title, prefix)}-${suffix}.pdf`);
    } catch {
      toast.error(t("proposal-editor:send.download_error"));
    } finally {
      setDownloading(false);
    }
  };

  const busy = send.isPending;

  return (
    <div className="flex items-center gap-2">
      {status === "DRAFT" ? (
        <SendButton busy={busy} fallbackUrl={fallbackUrl} onSend={sendAndCopy} describedBy={describedBy} />
      ) : (
        <Button variant="outline" onClick={sendAndCopy} disabled={busy}>
          <LinkIcon className="mr-2 h-4 w-4" />
          {busy ? t("proposal-editor:send.sending") : t("proposal-editor:send.copy_client_link")}
        </Button>
      )}

      {status === "SENT" && <ReopenButton proposalId={proposalId} />}

      {status === "SIGNED" && (
        <Button variant="outline" onClick={handleDownloadSigned} disabled={downloading}>
          <Download className="mr-2 h-4 w-4" />
          {downloading ? t("proposal-editor:send.downloading") : t("proposal-editor:send.download_signed")}
        </Button>
      )}
    </div>
  );
}

// Bouton "Rouvrir en brouillon" (SENT) : confirmé, car le lien déjà transmis au client cesse de fonctionner.
function ReopenButton({ proposalId }: { proposalId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const reopen = useReopenProposal(proposalId);

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} disabled={reopen.isPending}>
        <RotateCcw className="mr-2 h-4 w-4" />
        {t("proposal-editor:reopen.action")}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("proposal-editor:reopen.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("proposal-editor:reopen.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("proposal-editor:reopen.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => reopen.mutate()}>{t("proposal-editor:reopen.confirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// Bouton "Envoyer" (DRAFT) avec son Popover de secours clipboard. Le Popover s'ouvre uniquement quand
// la copie automatique a échoué (fallbackUrl non null) : Input lecture seule + bouton copie manuelle.
function SendButton({
  busy,
  fallbackUrl,
  onSend,
  describedBy,
}: {
  busy: boolean;
  fallbackUrl: string | null;
  onSend: () => void;
  describedBy?: string;
}) {
  const { t } = useTranslation();
  const open = fallbackUrl !== null;

  const copyManually = async () => {
    if (fallbackUrl) {
      // Dernière tentative clipboard ; sinon l'opérateur sélectionne le texte de l'Input manuellement.
      const ok = await tryCopy(fallbackUrl);
      if (ok) toast.success(t("proposal-editor:send.copied"));
    }
  };

  return (
    <Popover open={open}>
      <PopoverTrigger asChild>
        <Button onClick={onSend} disabled={busy} aria-describedby={describedBy}>
          <Send className="mr-2 h-4 w-4" />
          {busy ? t("proposal-editor:send.sending") : t("proposal-editor:send.send")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <p className="mb-2 text-xs font-semibold text-slate-700">{t("proposal-editor:send.client_link")}</p>
        <div className="flex items-center gap-2">
          <Input value={fallbackUrl ?? ""} readOnly className="h-9 text-xs" />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={copyManually}
            aria-label={t("proposal-editor:send.copy_aria")}
          >
            <Copy className="h-4 w-4" />
          </Button>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          {t("proposal-editor:send.manual_hint")}
        </p>
      </PopoverContent>
    </Popover>
  );
}
