import { useRef, useState, type MouseEvent } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import { InvoiceSource, type InvoiceDetailDto } from "@nolvi/shared";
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
import { apiErrorCode } from "@/shared/api/client";
import { toast } from "@/shared/ui/sonner";
import { EM_DASH, formatDate, formatNumber } from "@/shared/lib/format";
import { CLIENT_ORGS_KEY } from "@/entities/client-org/api";
import { INVOICES_KEY, useIssueInvoice, useUpdateInvoice } from "@/entities/invoice/api";
import {
  depositDraftIdFromError,
  isBalanceInvoice,
  isDepositDeductionLine,
  LEGAL_CHECKLIST_ID,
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
const PERCENT_FACTOR = 100;
const MAX_RATE_FRACTION_DIGITS = 2;

// Refus d'émission 400 : le serveur fait foi (D-06), on relit la facture, l'identité vendeur et les clients
// pour que la checklist se recalcule sur des données fraîches (T-07-52).
export function invalidateAfterLegalRefusal(queryClient: QueryClient): void {
  queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
  queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
  queryClient.invalidateQueries({ queryKey: CLIENT_ORGS_KEY });
}

// Après la fermeture du dialogue : le focus va au titre de la checklist (UI-SPEC S1), pas au bouton déclencheur.
export function focusLegalChecklist(doc: Pick<Document, "getElementById"> = document): void {
  const heading = doc.getElementById(LEGAL_CHECKLIST_ID);
  heading?.focus();
  heading?.scrollIntoView?.({ block: "center" });
}

interface IssueInvoiceDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "clientName" | "isDeposit" | "docType" | "lines" | "depositSnapshot"> &
    Partial<Pick<InvoiceDetailDto, "publicRoutingMode">>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// D-14 : un client public en mode manuel se dépose à la main sur Chorus Pro. Simple rappel, aucun bouton :
// l'émission n'est jamais refusée. Le mode vient du serveur (publicRoutingMode), jamais déduit ici.
export function PublicBuyerIssueNote({ mode }: { mode: InvoiceDetailDto["publicRoutingMode"] | undefined }) {
  const { t } = useTranslation();
  if (mode !== "manual") return null;
  return <p className="text-sm text-slate-700">{t("invoice-issue:issue.public_note")}</p>;
}

export interface DepositPendingAlertProps {
  depositInvoiceId: string;
  isBalance: boolean;
  onNavigate: () => void;
}

// D-22 : refus d'émission du solde tant qu'un acompte du projet attend sa facture ; même construction que le refus légal d'avoir.
export function DepositPendingAlert({ depositInvoiceId, isBalance, onNavigate }: DepositPendingAlertProps) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="flex-1">
          <p className="text-sm font-semibold">{t("invoice-issue:issue.deposit_pending.title")}</p>
          <p className="mt-1 text-xs">
            {isBalance ? t("invoice-issue:issue.deposit_pending.balance") : t("invoice-issue:issue.deposit_pending.other")}
          </p>
          <Link
            to={`/invoices/${depositInvoiceId}`}
            onClick={onNavigate}
            className="mt-2 inline-block text-xs text-slate-900 underline underline-offset-2"
          >
            {t("invoice-issue:issue.deposit_pending.link")}
          </Link>
        </div>
      </div>
    </div>
  );
}

export interface DepositRateFallbackNoteProps {
  lines: readonly Pick<InvoiceDetailDto["lines"][number], "sourceType" | "vatRate">[];
  // `depositSnapshot.rateCorrectedAt` : date ISO de la correction du taux par le propriétaire, absente sinon.
  rateCorrectedAt?: string | null;
}

// G-03-10 : le budget du projet était illisible, la TVA de l'acompte a été calculée au taux par défaut de l'organisation.
// L'owner le vérifie avant de numéroter (D-05, D-07) : une facture émise ne se corrige que par un avoir.
// 03 IN-07 : une fois le taux corrigé, la note dit la date et le taux de la correction au lieu de redire que le budget
// est illisible ; elle reste affichée puisque le taux reste corrigeable jusqu'à l'émission. 07.1 WR-05 : l'état passe de
// « à agir » à « fait, à vérifier » : style neutre (bordure ardoise, icône Info), l'ambre reste au taux à vérifier ; une
// date illisible (formatDate rend EM_DASH) retombe sur le texte d'origine plutôt que « corrigé le — ».
export function DepositRateFallbackNote({ lines, rateCorrectedAt }: DepositRateFallbackNoteProps) {
  const { t } = useTranslation();
  const rates = [
    ...new Set(lines.filter((line) => line.sourceType === InvoiceSource.DEPOSIT).map((line) => Number(line.vatRate))),
  ]
    .map((rate) =>
      t("invoice-issue:issue.rate_fallback.rate", {
        rate: formatNumber(rate * PERCENT_FACTOR, { maximumFractionDigits: MAX_RATE_FRACTION_DIGITS }),
      }),
    )
    .join(t("invoice-issue:issue.rate_fallback.join"));
  const correctedOn = rateCorrectedAt ? formatDate(rateCorrectedAt) : null;
  const isCorrected = correctedOn !== null && correctedOn !== EM_DASH;
  const Icon = isCorrected ? Info : AlertTriangle;
  return (
    <div
      role="status"
      className={
        isCorrected
          ? "rounded-md border border-slate-300 bg-slate-50 p-3 text-slate-700"
          : "rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700"
      }
    >
      <div className="flex items-start gap-2">
        <Icon className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          {isCorrected ? (
            <>
              <p className="text-sm font-semibold">{t("invoice-issue:issue.rate_fallback.corrected_title")}</p>
              <p className="mt-1 text-xs">
                {t("invoice-issue:issue.rate_fallback.corrected_body", { date: correctedOn, rates })}
              </p>
            </>
          ) : (
            <>
              <p className="text-sm font-semibold">{t("invoice-issue:issue.rate_fallback.title")}</p>
              <p className="mt-1 text-xs">{t("invoice-issue:issue.rate_fallback.body", { rates })}</p>
            </>
          )}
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
  const { t } = useTranslation();
  const copy = undeductedDepositCopy(undeducted.entries.length);
  return (
    <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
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
            {isDeducting ? t("invoice-issue:issue.undeducted.deducting") : t("invoice-issue:issue.undeducted.deduct")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function IssueInvoiceDialog({ invoice, open, onOpenChange }: IssueInvoiceDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { mutate, isPending } = useIssueInvoice();
  const { mutate: updateInvoice, isPending: isDeducting } = useUpdateInvoice(invoice.id);
  const [depositPendingId, setDepositPendingId] = useState<string | null>(null);
  const [undeducted, setUndeducted] = useState<UndeductedDeposits | null>(null);
  const focusChecklistOnClose = useRef(false);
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
            toast.error(t("invoice-issue:issue.toast.deduct_unavailable"));
            queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
            setUndeducted(null);
            onOpenChange(false);
            return;
          }
          toast.error(t("invoice-issue:issue.toast.deduct_error"));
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
        toast.success(
          issued.invoiceNumber
            ? t("invoice-issue:issue.toast.issued_numbered", { number: issued.invoiceNumber })
            : t("invoice-issue:issue.toast.issued"),
        );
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
          toast.error(t("invoice-issue:issue.toast.deposit_pending"));
          onOpenChange(false);
          return;
        }
        if (code === DEPOSIT_AVAILABLE_UNSELECTED_CODE) {
          const result = undeductedDepositsFromError(error);
          if (result !== null) {
            setUndeducted(result);
            return;
          }
          toast.error(t("invoice-issue:issue.toast.undeducted_fallback"));
          onOpenChange(false);
          return;
        }
        if (code === LEGAL_INCOMPLETE_CODE) {
          toast.error(t("invoice-issue:issue.toast.legal_missing"));
          invalidateAfterLegalRefusal(queryClient);
          focusChecklistOnClose.current = true;
          onOpenChange(false);
          return;
        }
        toast.error(
          mutationErrorMessage(
            error,
            { [HTTP_FORBIDDEN]: t("invoice-issue:issue.toast.owner_only") },
            t("invoice-issue:issue.toast.generic_error"),
          ),
        );
        queryClient.invalidateQueries({ queryKey: ORG_SETTINGS_KEY });
        queryClient.invalidateQueries({ queryKey: CLIENT_ORGS_KEY });
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          if (!focusChecklistOnClose.current) return;
          focusChecklistOnClose.current = false;
          event.preventDefault();
          focusLegalChecklist();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>
            {isDeposit ? t("invoice-issue:issue.title_deposit") : t("invoice-issue:issue.title_default")}
          </AlertDialogTitle>
          <AlertDialogDescription>{t("invoice-issue:issue.description")}</AlertDialogDescription>
          {invoice.clientName && <p className="text-xs text-slate-500">{invoice.clientName}</p>}
          {isDeposit && <p className="text-xs text-slate-500">{t("invoice-issue:issue.deposit_note")}</p>}
          {hasDeductions && <p className="text-xs text-slate-500">{t("invoice-issue:issue.deductions_note")}</p>}
          <PublicBuyerIssueNote mode={invoice.publicRoutingMode} />
        </AlertDialogHeader>
        {isDeposit && invoice.depositSnapshot?.rateFallback === true && (
          <DepositRateFallbackNote lines={invoice.lines} rateCorrectedAt={invoice.depositSnapshot.rateCorrectedAt} />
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
              {t("invoice-issue:issue.cancel")}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleIssue}>
            <Button disabled={isBusy} aria-busy={isPending}>
              {isPending ? t("invoice-issue:issue.confirm_pending") : t("invoice-issue:issue.confirm")}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
