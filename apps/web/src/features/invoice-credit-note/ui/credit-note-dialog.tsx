import { useState, type MouseEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { InvoiceDetailDto, MissingLegalField } from "@nolvi/shared";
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
import { CLIENT_ORGS_KEY } from "@/entities/client-org/api";
import { formatEur } from "@/shared/lib/format-eur";
import { useCreateCreditNote } from "@/entities/invoice/api";
import {
  citedByFromError,
  legalMissingFromError,
  mutationErrorMessage,
} from "@/entities/invoice/model";
import { ORG_SETTINGS_KEY } from "@/entities/legal/api";
import { refundPlanNotice } from "@/entities/refund/model";
import { citedRefusalEntries, creditNoteDepositNotices } from "../model";

// Confirmation destructive avant création d'un avoir total (D-05, B-06). Le serveur reste l'autorité
// (owner-only 403, un seul avoir par facture 409 CREDIT_NOTE_EXISTS, acompte cité 409 DEPOSIT_CITED D-20,
// identité légale incomplète 400). Le 409 est aiguillé sur le code du corps, jamais sur le statut seul. Le dialog
// reste ouvert pendant l'envoi et après un refus légal ou d'acompte cité : il liste les manques ou les
// factures à avoirer d'abord, un nouvel essai se fait en un clic. Le clic est le consentement au remboursement (D-01) :
// l'avis et le libellé du bouton viennent du plan serveur seul (`refundPlan`), jamais d'un moyen de paiement (C6).

const HTTP_FORBIDDEN = 403;
const CREDIT_NOTE_EXISTS_CODE = "CREDIT_NOTE_EXISTS";
const DEPOSIT_CITED_CODE = "DEPOSIT_CITED";
const CENTS_PER_EUR = 100;
const LINK_CLASS = "text-slate-900 underline underline-offset-2";

interface CreditNoteDialogProps {
  invoice: Pick<
    InvoiceDetailDto,
    "id" | "invoiceNumber" | "lines" | "isDeposit" | "docType" | "refundPlan" | "ttcTotal"
  >;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Slot fourni par la page : mêmes libellés et actions que la checklist d'émission (la feature n'importe pas la page). */
  renderLegalMissing: (missing: readonly MissingLegalField[]) => ReactNode;
}

export function CreditNoteDialog({ invoice, open, onOpenChange, renderLegalMissing }: CreditNoteDialogProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [legalMissing, setLegalMissing] = useState<MissingLegalField[] | null>(null);
  const [citedBy, setCitedBy] = useState<{ id: string; label: string }[] | null>(null);
  const { mutate, isPending } = useCreateCreditNote();
  const label = invoice.invoiceNumber ?? t("invoice-issue:credit_note.this_invoice");
  const refundNotice = refundPlanNotice(invoice.refundPlan);
  const planKind = invoice.refundPlan?.kind ?? "NONE";
  const planAmount = formatEur((invoice.refundPlan?.amountCents ?? 0) / CENTS_PER_EUR);
  const hasTimeLines = invoice.lines.some((line) => line.sourceType === "TIME");
  const hasBudgetLines = invoice.lines.some((line) => line.sourceType === "BUDGET");
  const depositNotices = creditNoteDepositNotices(invoice);

  // Le toast cite l'avoir d'abord, puis le remboursement selon le plan ; il n'affirme jamais qu'il a abouti.
  const createdToastMessage = (number: string | null): string => {
    if (number === null) return t("invoice-issue:credit_note.toast.created");
    if (planKind === "STRIPE") return t("refund:toast.created_stripe", { number });
    if (planKind === "MANUAL") return t("refund:toast.created_manual", { number });
    return t("invoice-issue:credit_note.toast.created_numbered", { number });
  };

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
        toast.success(createdToastMessage(creditNote.invoiceNumber), {
          action: {
            label: t("invoice-issue:credit_note.toast.view"),
            onClick: () => navigate(`/invoices/${creditNote.id}`),
          },
        });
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
            ? t("invoice-issue:credit_note.toast.exists")
            : mutationErrorMessage(
                error,
                { [HTTP_FORBIDDEN]: t("invoice-issue:credit_note.toast.owner_only") },
                t("invoice-issue:credit_note.toast.generic_error"),
              ),
        );
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("invoice-issue:credit_note.title", { label })}</AlertDialogTitle>
          <AlertDialogDescription>{t("invoice-issue:credit_note.description")}</AlertDialogDescription>
          {hasTimeLines && <p className="text-xs text-slate-500">{t("invoice-issue:credit_note.release_time")}</p>}
          {hasBudgetLines && <p className="text-xs text-slate-500">{t("invoice-issue:credit_note.release_budget")}</p>}
          {depositNotices.map((notice) => (
            <p key={notice} className="text-xs text-slate-500">
              {notice}
            </p>
          ))}
        </AlertDialogHeader>
        {refundNotice && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
          >
            <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="flex-1">
              <p>
                {refundNotice.key === "refund:plan.stripe"
                  ? t("refund:plan.stripe", { amount: planAmount })
                  : t("refund:plan.manual")}
              </p>
              {refundNotice.showGap && (
                <p className="mt-1 text-xs text-slate-500">
                  {t("refund:plan.amount_gap", { paid: planAmount, total: formatEur(invoice.ttcTotal) })}
                </p>
              )}
            </div>
          </div>
        )}
        {legalMissing && (
          <div
            role="alert"
            className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="flex-1">
                <p className="text-sm font-semibold">{t("invoice-issue:credit_note.legal_missing.title")}</p>
                <p className="mt-1 text-xs">{t("invoice-issue:credit_note.legal_missing.body")}</p>
                {renderLegalMissing(legalMissing)}
              </div>
            </div>
          </div>
        )}
        {citedBy && (
          <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="flex-1">
                <p className="text-sm font-semibold">{t("invoice-issue:credit_note.cited.title")}</p>
                <p className="mt-1 text-xs">{t("invoice-issue:credit_note.cited.body")}</p>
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
              {t("invoice-issue:credit_note.cancel")}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleCreate}>
            <Button
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={isPending}
              aria-busy={isPending}
            >
              {isPending
                ? t("invoice-issue:credit_note.confirm_pending")
                : planKind === "STRIPE"
                  ? t("refund:plan.confirm_refund")
                  : t("invoice-issue:credit_note.confirm")}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
