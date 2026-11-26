import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { AlertTriangle, Check, Copy, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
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
import { expiryMessage, regenerateErrorMessage } from "../model";

// Lien de paiement public copiable (D-10). Le serveur renvoie le même token à chaque ouverture (D-20) :
// on peut donc rappeler la création sans risque. Le token n'est jamais loggé (T-6-47).

const COPIED_FEEDBACK_MS = 2000;
const DESCRIPTION_ID = "pay-link-description";

interface PayLinkDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "invoiceNumber" | "status">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function PayLinkDialog({ invoice, open, onOpenChange }: PayLinkDialogProps) {
  const { t } = useTranslation();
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
        toast.error(t("invoice-payment:pay_link.toast.create_error"));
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
        toast.success(t("invoice-payment:pay_link.toast.regenerated"));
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
      toast.success(t("invoice-payment:pay_link.toast.copied"));
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      inputRef.current?.select();
      toast.error(t("invoice-payment:pay_link.toast.copy_failed"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" aria-describedby={DESCRIPTION_ID}>
        <DialogHeader>
          <DialogTitle>{t("invoice-payment:pay_link.title")}</DialogTitle>
          <p id={DESCRIPTION_ID} className="text-sm text-slate-600">
            {t("invoice-payment:pay_link.description", { number: invoice.invoiceNumber ?? "" })}
          </p>
        </DialogHeader>
        {isPending || !url ? (
          <Skeleton className="h-9 w-full" role="status" aria-label={t("invoice-payment:pay_link.creating")} />
        ) : (
          <Input
            ref={inputRef}
            readOnly
            value={url}
            aria-label={t("invoice-payment:pay_link.input_label")}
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
            {t("invoice-payment:pay_link.close")}
          </Button>
          {canRegenerate && (
            <Button variant="outline" disabled={!url} onClick={() => setConfirmOpen(true)}>
              <RefreshCw className="h-4 w-4" />
              {t("invoice-payment:pay_link.regenerate.trigger")}
            </Button>
          )}
          <Button disabled={!url} onClick={handleCopy}>
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? t("invoice-payment:pay_link.copied") : t("invoice-payment:pay_link.copy")}
          </Button>
        </DialogFooter>
      </DialogContent>
      <AlertDialog open={confirmOpen} onOpenChange={(next) => !isRegenerating && setConfirmOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("invoice-payment:pay_link.regenerate.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("invoice-payment:pay_link.regenerate.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" disabled={isRegenerating}>
                {t("invoice-payment:pay_link.regenerate.cancel")}
              </Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild onClick={handleRegenerate}>
              <Button disabled={isRegenerating} aria-busy={isRegenerating}>
                {isRegenerating
                  ? t("invoice-payment:pay_link.regenerate.pending")
                  : t("invoice-payment:pay_link.regenerate.confirm")}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
