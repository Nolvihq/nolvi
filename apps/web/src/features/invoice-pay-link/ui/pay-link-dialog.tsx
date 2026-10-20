import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { AlertTriangle, Check, Copy, RefreshCw } from "lucide-react";
import type { InvoiceDetailDto, InvoicePayLinkDto } from "@kessel/shared";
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
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { toast } from "@/shared/ui/sonner";
import { useCreatePayLink, useRegeneratePayLink } from "@/entities/invoice/api";
import {
  REGENERATE_CONFIRM_ACTION,
  REGENERATE_CONFIRM_BODY,
  REGENERATE_CONFIRM_CANCEL,
  REGENERATE_CONFIRM_PENDING,
  REGENERATE_CONFIRM_TITLE,
  REGENERATE_SUCCESS_TOAST,
  REGENERATE_TRIGGER_LABEL,
  expiryMessage,
  regenerateErrorMessage,
} from "../model";

// Lien de paiement public copiable (D-10). Le serveur renvoie le même token à chaque ouverture (D-20) :
// on peut donc rappeler la création sans risque. Le token n'est jamais loggé (T-6-47).

const COPIED_FEEDBACK_MS = 2000;
const DESCRIPTION_ID = "pay-link-description";

const COPY_SUCCESS_TOAST = "Lien copié dans le presse-papiers.";
const COPY_FAILURE_TOAST = "Copie impossible. Sélectionnez le lien et copiez-le manuellement.";
const CREATE_ERROR_TOAST = "Impossible de créer le lien de paiement. Réessayez.";

interface PayLinkDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "invoiceNumber" | "status">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function PayLinkDialog({ invoice, open, onOpenChange }: PayLinkDialogProps) {
  const { mutate, data, isPending, reset } = useCreatePayLink();
  const { mutate: regenerate, isPending: isRegenerating } = useRegeneratePayLink();
  const [copied, setCopied] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [regeneratedLink, setRegeneratedLink] = useState<InvoicePayLinkDto | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) return;
    mutate(invoice.id, {
      onError: () => {
        toast.error(CREATE_ERROR_TOAST);
        onOpenChange(false);
      },
    });
    return () => {
      reset();
      setCopied(false);
      setConfirmOpen(false);
      setRegeneratedLink(null);
    };
  }, [open, invoice.id]); // seule l'ouverture déclenche la création (mutate/reset stables)

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const link = regeneratedLink ?? data ?? null;
  const url = link?.url ?? "";
  const canRegenerate = invoice.status !== "PAID";
  const expiry = link && canRegenerate ? expiryMessage(link.expiresAt, new Date()) : null;

  const handleRegenerate = (event: MouseEvent<HTMLButtonElement>) => {
    // Radix ferme l'AlertDialog au clic sur Action : on garde la main jusqu'à la réponse.
    event.preventDefault();
    if (isRegenerating) return;
    regenerate(invoice.id, {
      onSuccess: (next) => {
        setRegeneratedLink(next);
        setCopied(false);
        setConfirmOpen(false);
        toast.success(REGENERATE_SUCCESS_TOAST);
        setTimeout(() => inputRef.current?.focus(), 0);
      },
      onError: (error) => {
        toast.error(regenerateErrorMessage(error));
        setConfirmOpen(false);
      },
    });
  };

  const handleCopy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.success(COPY_SUCCESS_TOAST);
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      inputRef.current?.select();
      toast.error(COPY_FAILURE_TOAST);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" aria-describedby={DESCRIPTION_ID}>
        <DialogHeader>
          <DialogTitle>Lien de paiement</DialogTitle>
          <p id={DESCRIPTION_ID} className="text-sm text-slate-600">
            Envoyez ce lien à votre client. Il pourra régler la facture {invoice.invoiceNumber ?? ""} par carte.
          </p>
        </DialogHeader>
        {isPending || !url ? (
          <Skeleton className="h-9 w-full" role="status" aria-label="Création du lien" />
        ) : (
          <Input
            ref={inputRef}
            readOnly
            value={url}
            aria-label="Lien de paiement"
            className="font-mono text-xs"
            onFocus={(event) => event.currentTarget.select()}
          />
        )}
        {expiry && url && (
          <p
            role={expiry.tone === "amber" ? "status" : undefined}
            className={
              expiry.tone === "amber"
                ? "mt-2 flex items-center gap-1 text-xs text-amber-700"
                : "mt-2 text-xs text-slate-500"
            }
          >
            {expiry.tone === "amber" && <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />}
            <span className="tabular-nums">{expiry.text}</span>
          </p>
        )}
        <DialogFooter className="flex-wrap gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Fermer sans copier
          </Button>
          {canRegenerate && (
            <Button variant="outline" disabled={!url} onClick={() => setConfirmOpen(true)}>
              <RefreshCw className="h-4 w-4" />
              {REGENERATE_TRIGGER_LABEL}
            </Button>
          )}
          <Button disabled={!url} onClick={handleCopy}>
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? "Lien copié" : "Copier le lien"}
          </Button>
        </DialogFooter>
      </DialogContent>
      <AlertDialog open={confirmOpen} onOpenChange={(next) => !isRegenerating && setConfirmOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{REGENERATE_CONFIRM_TITLE}</AlertDialogTitle>
            <AlertDialogDescription>{REGENERATE_CONFIRM_BODY}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" disabled={isRegenerating}>
                {REGENERATE_CONFIRM_CANCEL}
              </Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild onClick={handleRegenerate}>
              <Button disabled={isRegenerating} aria-busy={isRegenerating}>
                {isRegenerating ? REGENERATE_CONFIRM_PENDING : REGENERATE_CONFIRM_ACTION}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
