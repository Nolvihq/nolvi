import { useState, type MouseEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import type { InvoiceDetailDto, MissingLegalField } from "@kessel/shared";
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
import { toast } from "@/shared/ui/sonner";
import { CLIENT_ORGS_KEY } from "@/entities/client-org/api";
import { useCreateCreditNote } from "@/entities/invoice/api";
import {
  apiErrorCode,
  citedByFromError,
  legalMissingFromError,
  mutationErrorMessage,
} from "@/entities/invoice/model";
import { ORG_SETTINGS_KEY } from "@/entities/legal/api";
import { citedRefusalEntries, creditNoteDepositNotices, creditNoteRefundWarning } from "../model";

// Confirmation destructive avant création d'un avoir total (D-05, B-06). Le serveur reste l'autorité
// (owner-only 403, un seul avoir par facture 409 CREDIT_NOTE_EXISTS, acompte cité 409 DEPOSIT_CITED D-20,
// identité légale incomplète 400). Le 409 est aiguillé sur le code du corps, jamais sur le statut seul. Le dialog
// reste ouvert pendant l'envoi et après un refus légal ou d'acompte cité : il liste les manques ou les
// factures à avoirer d'abord, un nouvel essai se fait en un clic.

const HTTP_FORBIDDEN = 403;
const CREDIT_NOTE_EXISTS_CODE = "CREDIT_NOTE_EXISTS";
const DEPOSIT_CITED_CODE = "DEPOSIT_CITED";
const LINK_CLASS = "text-slate-900 underline underline-offset-2";

const OWNER_ONLY_TOAST = "Seul le propriétaire peut créer un avoir.";
const EXISTS_TOAST = "Un avoir existe déjà pour cette facture.";
const GENERIC_ERROR_TOAST = "Impossible de créer l'avoir. Réessayez.";
const RELEASE_TIME_NOTICE = "Les saisies de temps de cette facture redeviendront facturables.";
const RELEASE_BUDGET_NOTICE = "Le budget du projet pourra être facturé de nouveau.";

interface CreditNoteDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "invoiceNumber" | "status" | "lines" | "isDeposit" | "docType">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Slot fourni par la page : mêmes libellés et actions que la checklist d'émission (la feature n'importe pas la page). */
  renderLegalMissing: (missing: readonly MissingLegalField[]) => ReactNode;
}

export function CreditNoteDialog({ invoice, open, onOpenChange, renderLegalMissing }: CreditNoteDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [legalMissing, setLegalMissing] = useState<MissingLegalField[] | null>(null);
  const [citedBy, setCitedBy] = useState<{ id: string; label: string }[] | null>(null);
  const { mutate, isPending } = useCreateCreditNote();
  const label = invoice.invoiceNumber ?? "cette facture";
  const refundWarning = creditNoteRefundWarning(invoice.status);
  const hasTimeLines = invoice.lines.some((line) => line.sourceType === "TIME");
  const hasBudgetLines = invoice.lines.some((line) => line.sourceType === "BUDGET");
  const depositNotices = creditNoteDepositNotices(invoice);

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    if (!next) {
      setLegalMissing(null);
      setCitedBy(null);
    }
    onOpenChange(next);
  };

  const handleCreate = (event: MouseEvent<HTMLButtonElement>) => {
    // Radix ferme l'AlertDialog au clic sur Action : on garde la main jusqu'à la réponse.
    event.preventDefault();
    if (isPending) return;
    setLegalMissing(null);
    setCitedBy(null);
    mutate(invoice.id, {
      onSuccess: (creditNote) => {
        toast.success(
          creditNote.invoiceNumber ? `Avoir ${creditNote.invoiceNumber} créé.` : "Avoir créé.",
          { action: { label: "Voir l'avoir", onClick: () => navigate(`/invoices/${creditNote.id}`) } },
        );
        onOpenChange(false);
      },
      onError: (error) => {
        const missing = legalMissingFromError(error);
        if (missing && missing.length > 0) {
          setLegalMissing(missing);
          queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
          queryClient.invalidateQueries({ queryKey: CLIENT_ORGS_KEY });
          return;
        }
        const code = apiErrorCode(error);
        if (code === DEPOSIT_CITED_CODE) {
          const entries = citedRefusalEntries(citedByFromError(error));
          if (entries.length > 0) {
            setCitedBy(entries);
            return;
          }
        }
        toast.error(
          code === CREDIT_NOTE_EXISTS_CODE
            ? EXISTS_TOAST
            : mutationErrorMessage(error, { [HTTP_FORBIDDEN]: OWNER_ONLY_TOAST }, GENERIC_ERROR_TOAST),
        );
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Créer un avoir pour {label} ?</AlertDialogTitle>
          <AlertDialogDescription>
            L'avoir annule intégralement la facture : mêmes lignes, montants négatifs. Il reçoit son propre
            numéro (AV-…) et ne peut pas être modifié. Les avoirs partiels ne sont pas disponibles.
          </AlertDialogDescription>
          {hasTimeLines && <p className="text-xs text-slate-500">{RELEASE_TIME_NOTICE}</p>}
          {hasBudgetLines && <p className="text-xs text-slate-500">{RELEASE_BUDGET_NOTICE}</p>}
          {depositNotices.map((notice) => (
            <p key={notice} className="text-xs text-slate-500">
              {notice}
            </p>
          ))}
        </AlertDialogHeader>
        {refundWarning && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p className="flex-1">{refundWarning}</p>
          </div>
        )}
        {legalMissing && (
          <div
            role="alert"
            className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="flex-1">
                <p className="text-sm font-semibold">
                  Identité légale incomplète : l'avoir ne peut pas être créé.
                </p>
                <p className="mt-1 text-xs">
                  Complétez ces informations puis cliquez de nouveau sur Créer l'avoir :
                </p>
                {renderLegalMissing(legalMissing)}
              </div>
            </div>
          </div>
        )}
        {citedBy && (
          <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="flex-1">
                <p className="text-sm font-semibold">
                  Cet acompte est déduit sur une facture : l'avoir ne peut pas être créé.
                </p>
                <p className="mt-1 text-xs">
                  Créez d'abord un avoir sur la facture de solde pour libérer l'acompte, puis revenez ici :
                </p>
                <ul className="mt-2 list-inside list-disc text-xs">
                  {citedBy.map((entry) => (
                    <li key={entry.id}>
                      <Link to={`/invoices/${entry.id}`} onClick={() => handleOpenChange(false)} className={LINK_CLASS}>
                        {entry.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              Ne pas créer l'avoir
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleCreate}>
            <Button
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={isPending}
              aria-busy={isPending}
            >
              {isPending ? "Création…" : "Créer l'avoir"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
