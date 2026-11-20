import { useState, type MouseEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { formatVatRatePercent, InvoiceSource, type InvoiceDetailDto } from "@kessel/shared";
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
import { INVOICES_KEY, useIssueInvoice, useUpdateInvoice } from "@/entities/invoice/api";
import {
  apiErrorCode,
  depositDraftIdFromError,
  isBalanceInvoice,
  isDepositDeductionLine,
  mutationErrorMessage,
  undeductedDepositCopy,
  undeductedDepositLabel,
  undeductedDepositsFromError,
  type UndeductedDeposits,
} from "@/entities/invoice/model";
import { ORG_SETTINGS_KEY } from "@/entities/legal/api";

// Confirmation d'irréversibilité avant émission (T-6-45). Le dialog reste ouvert pendant l'envoi et le
// bouton est désactivé : pas de double émission. Le serveur reste l'autorité (owner-only 403, garde
// d'identité légale 400 LEGAL_IDENTITY_INCOMPLETE, acompte en brouillon 409 DEPOSIT_DRAFT_PENDING D-22,
// acompte disponible non déduit 409 DEPOSIT_AVAILABLE_UNSELECTED CR-01) ; l'aiguillage se fait sur le code du
// corps, jamais sur le statut seul. Sur refus légal on rafraîchit l'identité vendeur et les clients pour
// recalculer la checklist. Sur D-22 et CR-01 le dialog reste ouvert. CR-01 n'est reçu que sur un solde : le
// bouton de déduction en est l'issue unique ; son succès ferme le dialog sans relancer l'émission (D-07 :
// l'owner voit le nouveau net à payer avant de numéroter).

const HTTP_FORBIDDEN = 403;
const LEGAL_INCOMPLETE_CODE = "LEGAL_IDENTITY_INCOMPLETE";
const DEPOSIT_DRAFT_PENDING_CODE = "DEPOSIT_DRAFT_PENDING";
const DEPOSIT_AVAILABLE_UNSELECTED_CODE = "DEPOSIT_AVAILABLE_UNSELECTED";
const DEPOSIT_UNAVAILABLE_CODE = "DEPOSIT_UNAVAILABLE";

const LEGAL_MISSING_TOAST = "Informations légales manquantes. Complétez-les puis réessayez.";
const OWNER_ONLY_TOAST = "Seul le propriétaire peut émettre une facture.";
const GENERIC_ERROR_TOAST = "Impossible d'émettre la facture. Réessayez.";
const DEPOSIT_PENDING_FALLBACK_TOAST = "Un acompte du projet est encore en brouillon. Émettez-le d'abord.";
const UNDEDUCTED_FALLBACK_TOAST =
  "Un acompte du projet n'est pas déduit de ce solde. Rechargez la page et réessayez.";
const DEDUCT_UNAVAILABLE_TOAST =
  "Un acompte sélectionné n'est plus disponible. Relancez l'émission pour obtenir la liste à jour.";
const DEDUCT_ERROR_TOAST = "Impossible de déduire l'acompte. Réessayez.";
const DEPOSIT_TITLE ="Émettre cette facture d'acompte ?";
const DEFAULT_TITLE = "Émettre cette facture ?";
const DEPOSIT_ISSUE_NOTE =
  "Elle sera marquée Payée à l'émission, à la date d'encaissement, et envoyée par email au contact du deal, PDF joint.";
const DEDUCTIONS_ISSUE_NOTE =
  "Les acomptes déduits sont soustraits de la facture. Si le net à payer est de 0 €, elle est marquée Payée dès l'émission, sans lien de paiement ni relance.";

interface IssueInvoiceDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "clientName" | "isDeposit" | "docType" | "lines" | "depositSnapshot">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export interface DepositPendingAlertProps {
  depositInvoiceId: string;
  isBalance: boolean;
  onNavigate: () => void;
}

const DEPOSIT_PENDING_BALANCE_SENTENCE =
  "Émettez d'abord la facture d'acompte. Vous la déduirez ensuite de ce solde avant de l'émettre.";
// Facture de temps ou libre : émettre sans déduire reste permis (D-09).
const DEPOSIT_PENDING_SENTENCE = "Émettez d'abord la facture d'acompte, puis émettez celle-ci.";

// D-22 : refus d'émission du solde tant qu'un acompte du projet attend sa facture ; même construction que le refus légal d'avoir.
export function DepositPendingAlert({ depositInvoiceId, isBalance, onNavigate }: DepositPendingAlertProps) {
  return (
    <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="flex-1">
          <p className="text-sm font-semibold">Un acompte du projet attend sa facture.</p>
          <p className="mt-1 text-xs">{isBalance ? DEPOSIT_PENDING_BALANCE_SENTENCE : DEPOSIT_PENDING_SENTENCE}</p>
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

export interface DepositRateFallbackNoteProps {
  lines: readonly Pick<InvoiceDetailDto["lines"][number], "sourceType" | "vatRate">[];
}

const RATE_FALLBACK_TITLE = "Taux de TVA à vérifier.";

// G-03-10 : le budget du projet était illisible, la TVA de l'acompte a été calculée au taux par défaut de l'organisation.
// L'owner le vérifie avant de numéroter (D-05, D-07) : une facture émise ne se corrige que par un avoir.
export function DepositRateFallbackNote({ lines }: DepositRateFallbackNoteProps) {
  const rates = [
    ...new Set(lines.filter((line) => line.sourceType === InvoiceSource.DEPOSIT).map((line) => Number(line.vatRate))),
  ]
    .map((rate) => `${formatVatRatePercent(rate)} %`)
    .join(" et ");
  return (
    <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{RATE_FALLBACK_TITLE}</p>
          <p className="mt-1 text-xs">
            Le budget du projet est illisible : la TVA de cet acompte a été calculée au taux de {rates}. Vérifiez-le
            avant d'émettre, une facture émise ne se corrige que par un avoir.
          </p>
        </div>
      </div>
    </div>
  );
}

export interface UndeductedDepositsAlertProps {
  undeducted: UndeductedDeposits;
  isDeducting: boolean;
  disabled: boolean;
  onDeduct: () => void;
}

// CR-01 : refus d'émission d'un solde qui laisse de côté un acompte disponible ; même construction que D-22.
export function UndeductedDepositsAlert({ undeducted, isDeducting, disabled, onDeduct }: UndeductedDepositsAlertProps) {
  const copy = undeductedDepositCopy(undeducted.entries.length);
  return (
    <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{copy.title}</p>
          <p className="mt-1 text-xs">{copy.sentence}</p>
          <ul className="mt-1 text-xs">
            {undeducted.entries.map((entry) => (
              <li key={`${entry.ref.kind}-${entry.ref.id}`} className="break-words">
                {undeductedDepositLabel(entry)}
              </li>
            ))}
          </ul>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            disabled={disabled}
            aria-busy={isDeducting}
            onClick={onDeduct}
          >
            {isDeducting ? "Déduction…" : "Déduire de cette facture"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function IssueInvoiceDialog({ invoice, open, onOpenChange }: IssueInvoiceDialogProps) {
  const queryClient = useQueryClient();
  const { mutate, isPending } = useIssueInvoice();
  const { mutate: updateInvoice, isPending: isDeducting } = useUpdateInvoice(invoice.id);
  const [depositPendingId, setDepositPendingId] = useState<string | null>(null);
  const [undeducted, setUndeducted] = useState<UndeductedDeposits | null>(null);
  const isBusy = isPending || isDeducting;
  const isDeposit = invoice.isDeposit && invoice.docType === "INVOICE";
  const hasDeductions = invoice.lines.some((line) => isDepositDeductionLine(line, invoice.docType));

  const handleOpenChange = (next: boolean) => {
    if (isBusy) return;
    if (!next) {
      setDepositPendingId(null);
      setUndeducted(null);
    }
    onOpenChange(next);
  };

  const handleDeduct = () => {
    if (undeducted === null || isBusy) return;
    updateInvoice(
      { depositRefs: undeducted.depositRefs },
      {
        onSuccess: () => {
          toast.success(undeductedDepositCopy(undeducted.entries.length).success);
          setUndeducted(null);
          onOpenChange(false);
        },
        onError: (error) => {
          if (apiErrorCode(error) === DEPOSIT_UNAVAILABLE_CODE) {
            toast.error(DEDUCT_UNAVAILABLE_TOAST);
            queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
            setUndeducted(null);
            onOpenChange(false);
            return;
          }
          toast.error(DEDUCT_ERROR_TOAST);
        },
      },
    );
  };

  const handleIssue = (event: MouseEvent<HTMLButtonElement>) => {
    // Radix ferme l'AlertDialog au clic sur Action : on garde la main jusqu'à la réponse.
    event.preventDefault();
    if (isBusy) return;
    setDepositPendingId(null);
    setUndeducted(null);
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
        if (code === DEPOSIT_AVAILABLE_UNSELECTED_CODE) {
          const result = undeductedDepositsFromError(error);
          if (result !== null) {
            setUndeducted(result);
            return;
          }
          toast.error(UNDEDUCTED_FALLBACK_TOAST);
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
        {isDeposit && invoice.depositSnapshot?.rateFallback === true && (
          <DepositRateFallbackNote lines={invoice.lines} />
        )}
        {depositPendingId !== null && (
          <DepositPendingAlert
            depositInvoiceId={depositPendingId}
            isBalance={isBalanceInvoice(invoice)}
            onNavigate={() => handleOpenChange(false)}
          />
        )}
        {undeducted !== null && (
          <UndeductedDepositsAlert
            undeducted={undeducted}
            isDeducting={isDeducting}
            disabled={isBusy}
            onDeduct={handleDeduct}
          />
        )}
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isBusy}>
              Ne pas émettre
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleIssue}>
            <Button disabled={isBusy} aria-busy={isPending}>
              {isPending ? "Émission…" : "Émettre la facture"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
