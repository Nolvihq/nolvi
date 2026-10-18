import { useEffect, useState } from "react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { toast } from "@/shared/ui/sonner";
import { useClientOrgs } from "@/entities/client-org/api";
import { useUpdateInvoice } from "@/entities/invoice/api";

// Rattachement d'un client à un brouillon (PATCH clientOrgId). Le Select ne propose que les clients
// de l'organisation ; le serveur vérifie de toute façon l'appartenance (assertClientInOrg, T-6-44).

const SUCCESS_TOAST = "Client rattaché.";
const ERROR_TOAST = "Impossible de rattacher le client. Réessayez.";

interface AttachClientDialogProps {
  invoiceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AttachClientDialog({ invoiceId, open, onOpenChange }: AttachClientDialogProps) {
  const [clientOrgId, setClientOrgId] = useState("");
  const { data: clients = [] } = useClientOrgs();
  const { mutate, isPending } = useUpdateInvoice(invoiceId);

  // Repart d'une sélection vide à chaque ouverture.
  useEffect(() => {
    if (open) setClientOrgId("");
  }, [open]);

  const attach = () => {
    if (!clientOrgId) return;
    mutate(
      { clientOrgId },
      {
        onSuccess: () => {
          toast.success(SUCCESS_TOAST);
          onOpenChange(false);
        },
        onError: () => toast.error(ERROR_TOAST),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Rattacher un client</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col">
          <Label htmlFor="attach-client-select" className="mb-1.5">
            Client
          </Label>
          <Select value={clientOrgId} onValueChange={setClientOrgId} disabled={isPending}>
            <SelectTrigger id="attach-client-select">
              <SelectValue placeholder="Choisir un client" />
            </SelectTrigger>
            <SelectContent>
              {clients.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Fermer sans rattacher
          </Button>
          <Button type="button" onClick={attach} disabled={isPending || !clientOrgId} aria-busy={isPending}>
            {isPending ? "Enregistrement…" : "Rattacher le client"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
