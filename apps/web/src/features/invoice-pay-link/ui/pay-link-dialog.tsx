import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { toast } from "@/shared/ui/sonner";
import { useCreatePayLink } from "@/entities/invoice/api";

// Lien de paiement public copiable (D-10). Le serveur renvoie le même token à chaque ouverture (D-20) :
// on peut donc rappeler la création sans risque. Le token n'est jamais loggé (T-6-47).

const COPIED_FEEDBACK_MS = 2000;
const DESCRIPTION_ID = "pay-link-description";

const COPY_SUCCESS_TOAST = "Lien copié dans le presse-papiers.";
const COPY_FAILURE_TOAST = "Copie impossible. Sélectionnez le lien et copiez-le manuellement.";
const CREATE_ERROR_TOAST = "Impossible de créer le lien de paiement. Réessayez.";

interface PayLinkDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "invoiceNumber">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function PayLinkDialog({ invoice, open, onOpenChange }: PayLinkDialogProps) {
  const { mutate, data, isPending, reset } = useCreatePayLink();
  const [copied, setCopied] = useState(false);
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
    };
  }, [open, invoice.id]); // seule l'ouverture déclenche la création (mutate/reset stables)

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const url = data?.url ?? "";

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
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Fermer sans copier
          </Button>
          <Button disabled={!url} onClick={handleCopy}>
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? "Lien copié" : "Copier le lien"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
