import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BellRing, CircleCheck, Download, FileMinus, Link2, Send, Trash2 } from "lucide-react";
import type { ClientOrgDto, InvoiceDetailDto } from "@nolvi/shared";
import { i18n } from "@/shared/i18n";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { DeleteDraftDialog } from "@/features/invoice-issue/ui/delete-draft-dialog";
import { IssueInvoiceDialog } from "@/features/invoice-issue/ui/issue-invoice-dialog";
import { CreditNoteDialog } from "@/features/invoice-credit-note/ui/credit-note-dialog";
import { MarkPaidDialog } from "@/features/invoice-mark-paid/ui/mark-paid-dialog";
import { PayLinkDialog } from "@/features/invoice-pay-link/ui/pay-link-dialog";
import { MailActionButtons } from "@/features/invoice-send-email/ui/mail-action-buttons";
import { ReminderDialog } from "@/features/invoice-reminder/ui/reminder-dialog";
import { downloadInvoiceFile } from "@/entities/invoice/api";
import type { InvoiceActionFlags } from "@/entities/invoice/model";
import { INVOICE_TOOLTIP } from "@/entities/invoice/status";
import { useOrgSettings } from "@/pages/settings-vat/api";
import { LEGAL_CHECKLIST_ID } from "./legal-checklist";
import { LegalMissingList } from "@/widgets/legal-missing-list/ui/legal-missing-list";

// Groupe d'actions du détail : téléchargements PDF / Factur-X (INVUI-02/03), émission et suppression d'un
// brouillon (INVUI-02/04), avoir, relance et lien de paiement (INVUI-02).

type DownloadKind = "pdf" | "facturx";

const ISSUE_REASON_ID = "issue-disabled-reason";

interface IssueButtonProps {
  flags: InvoiceActionFlags;
  onClick: () => void;
}

// Bouton d'émission gardé (D-05, B-04). Désactivé : la raison est portée par un Tooltip (span focusable
// autour du bouton) et par aria-describedby (carte checklist pour "legal", texte sr-only pour "role").
function IssueButton({ flags, onClick }: IssueButtonProps) {
  const { t } = useTranslation();
  const button = (
    <Button disabled={!flags.issueEnabled} onClick={onClick}>
      <Send className="h-4 w-4" />
      {t("invoice-detail:actions.issue")}
    </Button>
  );
  if (flags.issueEnabled) return button;

  const isLegal = flags.issueDisabledReason === "legal";
  const reason = isLegal ? INVOICE_TOOLTIP.legalIncomplete : INVOICE_TOOLTIP.ownerOnly;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" tabIndex={0} aria-describedby={isLegal ? LEGAL_CHECKLIST_ID : ISSUE_REASON_ID}>
            {button}
          </span>
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      {!isLegal && (
        <span id={ISSUE_REASON_ID} className="sr-only">
          {reason}
        </span>
      )}
    </TooltipProvider>
  );
}

const MARK_PAID_REASON_ID = "mark-paid-disabled-reason";
const PAY_LINK_REASON_ID = "pay-link-disabled-reason";

interface DisabledWithReasonProps {
  id: string;
  reason: string;
  children: ReactNode;
}

// Bouton désactivé expliqué (B-04) : Tooltip sur un span focusable + texte sr-only relié par aria-describedby.
function DisabledWithReason({ id, reason, children }: DisabledWithReasonProps) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" tabIndex={0} aria-describedby={id}>
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      <span id={id} className="sr-only">
        {reason}
      </span>
    </TooltipProvider>
  );
}

interface MarkPaidButtonProps {
  flags: InvoiceActionFlags;
  onClick: () => void;
}

// Marquage manuel « payée » (D-13), owner-only : désactivé pour un non-owner ou une facture déjà avoirée.
function MarkPaidButton({ flags, onClick }: MarkPaidButtonProps) {
  const { t } = useTranslation();
  const button = (
    <Button variant="outline" disabled={!flags.markPaidEnabled} onClick={onClick}>
      <CircleCheck className="h-4 w-4" />
      {t("invoice-detail:actions.mark_paid")}
    </Button>
  );
  if (flags.markPaidEnabled) return button;

  const reason =
    flags.markPaidDisabledReason === "credit-note" ? INVOICE_TOOLTIP.creditNoteExists : INVOICE_TOOLTIP.ownerOnly;
  return (
    <DisabledWithReason id={MARK_PAID_REASON_ID} reason={reason}>
      {button}
    </DisabledWithReason>
  );
}

const CREDIT_NOTE_REASON_ID = "credit-note-disabled-reason";

export function creditNoteReason(reason: InvoiceActionFlags["creditNoteDisabledReason"]): string {
  if (reason === "exists") return INVOICE_TOOLTIP.creditNoteExists;
  if (reason === "cited") return i18n.t("invoice-detail:actions.cited_deposit");
  return INVOICE_TOOLTIP.ownerOnly;
}

interface CreditNoteButtonProps {
  flags: InvoiceActionFlags;
  onClick: () => void;
}

// Bouton d'avoir (D-05, D-17). Désactivé : raison en Tooltip + aria-describedby (rôle ou avoir existant).
function CreditNoteButton({ flags, onClick }: CreditNoteButtonProps) {
  const { t } = useTranslation();
  const button = (
    <Button variant="outline" disabled={!flags.creditNoteEnabled} onClick={onClick}>
      <FileMinus className="h-4 w-4" />
      {t("invoice-detail:actions.credit_note")}
    </Button>
  );
  if (flags.creditNoteEnabled) return button;

  const reason = creditNoteReason(flags.creditNoteDisabledReason);
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" tabIndex={0} aria-describedby={CREDIT_NOTE_REASON_ID}>
            {button}
          </span>
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      <span id={CREDIT_NOTE_REASON_ID} className="sr-only">
        {reason}
      </span>
    </TooltipProvider>
  );
}

interface PayLinkButtonProps {
  enabled: boolean;
  onClick: () => void;
}

// Lien de paiement : désactivé quand rien n'est à régler (TTC ≤ 0, D-11) ; « Marquer comme payée » reste dispo.
function PayLinkButton({ enabled, onClick }: PayLinkButtonProps) {
  const { t } = useTranslation();
  const button = (
    <Button variant="outline" disabled={!enabled} onClick={onClick}>
      <Link2 className="h-4 w-4" />
      {t("invoice-detail:actions.pay_link")}
    </Button>
  );
  if (enabled) return button;
  return (
    <DisabledWithReason id={PAY_LINK_REASON_ID} reason={t("invoice-detail:actions.nothing_due")}>
      {button}
    </DisabledWithReason>
  );
}

interface InvoiceActionsProps {
  invoice: InvoiceDetailDto;
  flags: InvoiceActionFlags;
  client: ClientOrgDto | null;
  isOwner: boolean;
}

export function InvoiceActions({ invoice, flags, client, isOwner }: InvoiceActionsProps) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<DownloadKind | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [creditNoteOpen, setCreditNoteOpen] = useState(false);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [payLinkOpen, setPayLinkOpen] = useState(false);
  const [markPaidOpen, setMarkPaidOpen] = useState(false);
  const { data: orgSettings } = useOrgSettings();

  const download = async (kind: DownloadKind) => {
    setPending(kind);
    try {
      await downloadInvoiceFile(invoice.id, kind, invoice.invoiceNumber ?? invoice.id);
    } catch {
      toast.error(
        kind === "pdf" ? t("invoice-detail:actions.pdf_error") : t("invoice-detail:actions.facturx_error"),
      );
    } finally {
      setPending(null);
    }
  };

  const showFacturx = flags.showDownloads && invoice.facturxStatus === "DONE";

  return (
    <div className="flex flex-wrap gap-2">
      {flags.showDownloads && (
        <Button variant="outline" disabled={pending !== null} aria-busy={pending === "pdf"} onClick={() => download("pdf")}>
          <Download className="h-4 w-4" />
          {pending === "pdf" ? t("invoice-detail:actions.download_pending") : t("invoice-detail:actions.download_pdf")}
        </Button>
      )}
      {showFacturx && (
        <Button
          variant="outline"
          disabled={pending !== null}
          aria-busy={pending === "facturx"}
          onClick={() => download("facturx")}
        >
          <Download className="h-4 w-4" />
          {pending === "facturx"
            ? t("invoice-detail:actions.download_pending")
            : t("invoice-detail:actions.download_facturx")}
        </Button>
      )}
      {flags.showDelete && (
        <Button variant="ghost" className="text-red-600" onClick={() => setDeleteOpen(true)}>
          <Trash2 className="h-4 w-4" />
          {t("invoice-detail:actions.delete_draft")}
        </Button>
      )}
      {flags.showPayLink && (
        <PayLinkButton
          enabled={flags.payLinkEnabled}
          onClick={() => setPayLinkOpen(true)}
        />
      )}
      {flags.paidNotice && <p className="self-center text-xs text-green-700">{t("invoice-detail:actions.already_paid")}</p>}
      <MailActionButtons invoice={invoice} flags={flags} orgLocale={orgSettings?.defaultLocale} />
      {flags.showReminder && (
        <Button variant="outline" onClick={() => setReminderOpen(true)}>
          <BellRing className="h-4 w-4" />
          {t("invoice-detail:actions.reminder")}
        </Button>
      )}
      {flags.showMarkPaid && <MarkPaidButton flags={flags} onClick={() => setMarkPaidOpen(true)} />}
      {flags.showCreditNote && <CreditNoteButton flags={flags} onClick={() => setCreditNoteOpen(true)} />}
      {flags.showIssue && <IssueButton flags={flags} onClick={() => setIssueOpen(true)} />}

      {flags.showIssue && (
        <IssueInvoiceDialog invoice={invoice} open={issueOpen} onOpenChange={setIssueOpen} />
      )}
      {flags.creditNoteEnabled && (
        <CreditNoteDialog
          invoice={invoice}
          open={creditNoteOpen}
          onOpenChange={setCreditNoteOpen}
          renderLegalMissing={(missing) => <LegalMissingList missing={missing} isOwner={isOwner} client={client} />}
        />
      )}
      {flags.markPaidEnabled && <MarkPaidDialog invoice={invoice} open={markPaidOpen} onOpenChange={setMarkPaidOpen} />}
      {flags.showPayLink && flags.payLinkEnabled && (
        <PayLinkDialog invoice={invoice} open={payLinkOpen} onOpenChange={setPayLinkOpen} />
      )}
      {flags.showReminder && (
        <ReminderDialog invoiceId={invoice.id} bank={invoice.bank} open={reminderOpen} onOpenChange={setReminderOpen} />
      )}
      {flags.showDelete && <DeleteDraftDialog invoiceId={invoice.id} open={deleteOpen} onOpenChange={setDeleteOpen} />}
    </div>
  );
}
