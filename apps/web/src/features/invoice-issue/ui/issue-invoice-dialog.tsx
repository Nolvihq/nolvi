import { useState, type MouseEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import type { InvoiceDetailDto } from "@kessel/shared";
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
import { useIssueInvoice } from "@/entities/invoice/api";
import { apiErrorCode, depositDraftIdFromError, isDepositDeductionLine, mutationErrorMessage } from "@/entities/invoice/model";
import { ORG_SETTINGS_KEY } from "@/entities/legal/api";

// Confirmation d'irréversibilité avant émission (T-6-45). Le dialog reste ouvert pendant l'envoi et le
// bouton est désactivé : pas de double émission. Le serveur reste l'autorité (owner-only 403, garde
// d'identité légale 400 LEGAL_IDENTITY_INCOMPLETE, acompte en brouillon 409 DEPOSIT_DRAFT_PENDING D-22) ;
// l'aiguillage se fait sur le code du corps, jamais sur le statut seul. Sur refus légal on rafraîchit
// l'identité vendeur et les clients pour recalculer la checklist. Sur D-22 le dialog reste ouvert.

const HTTP_FORBIDDEN = 403;
const LEGAL_INCOMPLETE_CODE = "LEGAL_IDENTITY_INCOMPLETE";
const DEPOSIT_DRAFT_PENDING_CODE = "DEPOSIT_DRAFT_PENDING";

const LEGAL_MISSING_TOAST = "Informations légales manquantes. Complétez-les puis réessayez.";
const OWNER_ONLY_TOAST = "Seul le propriétaire peut émettre une facture.";
const GENERIC_ERROR_TOAST = "Impossible d'émettre la facture. Réessayez.";
const DEPOSIT_PENDING_FALLBACK_TOAST = "Un acompte du projet est encore en brouillon. Émettez-le d'abord.";
const DEPOSIT_TITLE = "Émettre cette facture d'acompte ?";
const DEFAULT_TITLE = "Émettre cette facture ?";
const DEPOSIT_ISSUE_NOTE =
  "Elle sera marquée Payée à l'émission, à la date d'encaissement, et envoyée par email au contact du deal, PDF joint.";
const DEDUCTIONS_ISSUE_NOTE =
  "Les acomptes déduits sont soustraits de la facture. Si le net à payer est de 0 €, elle est marquée Payée dès l'émission, sans lien de paiement ni relance.";

interface IssueInvoiceDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "clientName" | "isDeposit" | "docType" | "lines">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface DepositPendingAlertProps {
  depositInvoiceId: string;
  onNavigate: () => void;
}

// D-22 : refus d'émission du solde tant qu'un acompte du projet attend sa facture ; même construction que le refus légal d'avoir.
function DepositPendingAlert({ depositInvoiceId, onNavigate }: DepositPendingAlertProps) {
  return (
    <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="flex-1">
          <p className="text-sm font-semibold">Un acompte du projet attend sa facture.</p>
          <p className="mt-1 text-xs">Émettez d'abord la facture d'acompte, puis émettez celle-ci.</p>
          <Link
            to={`/invoices/${depositInvoiceId}`}
            onClick={onNavigate}
            className="mt-2 inline-block text-xs text-slate-900 underline underline-offset-2"
          >
            Voir le brouillon d'acompte
          </Link>
        </div>
      </div>
    </div>
  );
}

export function IssueInvoiceDialog({ invoice, open, onOpenChange }: IssueInvoiceDialogProps) {
  const queryClient = useQueryClient();
  const { mutate, isPending } = useIssueInvoice();
  const [depositPendingId, setDepositPendingId] = useState<string | null>(null);
  const isDeposit = invoice.isDeposit && invoice.docType === "INVOICE";
  const hasDeductions = invoice.lines.some((line) => isDepositDeductionLine(line, invoice.docType));

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    if (!next) setDepositPendingId(null);
    onOpenChange(next);
  };

  const handleIssue = (event: MouseEvent<HTMLButtonElement>) => {
    // Radix ferme l'AlertDialog au clic sur Action : on garde la main jusqu'à la réponse.
    event.preventDefault();
    if (isPending) return;
    setDepositPendingId(null);
    mutate(invoice.id, {
      onSuccess: (issued) => {
        toast.success(issued.invoiceNumber ? `Facture ${issued.invoiceNumber} émise.` : "Facture émise.");
        onOpenChange(false);
      },
      onError: (error) => {
        const code = apiErrorCode(error);
        if (code === DEPOSIT_DRAFT_PENDING_CODE) {
          const depositId = depositDraftIdFromError(error);
          if (depositId !== null) {
            setDepositPendingId(depositId);
            return;
          }
          toast.error(DEPOSIT_PENDING_FALLBACK_TOAST);
          onOpenChange(false);
          return;
        }
        const message =
          code === LEGAL_INCOMPLETE_CODE
            ? LEGAL_MISSING_TOAST
            : mutationErrorMessage(error, { [HTTP_FORBIDDEN]: OWNER_ONLY_TOAST }, GENERIC_ERROR_TOAST);
        toast.error(message);
        queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
        queryClient.invalidateQueries({ queryKey: CLIENT_ORGS_KEY });
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{isDeposit ? DEPOSIT_TITLE : DEFAULT_TITLE}</AlertDialogTitle>
          <AlertDialogDescription>
            Un numéro définitif sera attribué et la facture ne pourra plus être modifiée. La seule correction
            possible sera un avoir.
          </AlertDialogDescription>
          {invoice.clientName && <p className="text-xs text-slate-500">{invoice.clientName}</p>}
          {isDeposit && <p className="text-xs text-slate-500">{DEPOSIT_ISSUE_NOTE}</p>}
          {hasDeductions && <p className="text-xs text-slate-500">{DEDUCTIONS_ISSUE_NOTE}</p>}
        </AlertDialogHeader>
        {depositPendingId !== null && (
          <DepositPendingAlert depositInvoiceId={depositPendingId} onNavigate={() => handleOpenChange(false)} />
        )}
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              Ne pas émettre
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleIssue}>
            <Button disabled={isPending} aria-busy={isPending}>
              {isPending ? "Émission…" : "Émettre la facture"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
