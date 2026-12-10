import { useState } from "react";
import { Mail } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { InvoiceDetailDto } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import type { InvoiceActionFlags } from "@/entities/invoice/model";
import { useMailStatus } from "@/entities/mail/api";
import { isMailActionDisabled, mailDisabledTooltip } from "@/entities/mail/model";
import { SendInvoiceDialog } from "./send-invoice-dialog";
import type { SendMode } from "../model";

// Boutons « Envoyer par email » et « Relancer le client » (UI-SPEC Surface 2). Désactivés sans SMTP ou
// pendant le chargement du statut (fail-closed, D-07) ; la raison est dite en Tooltip et en sr-only.

interface MailActionButtonsProps {
  invoice: Pick<InvoiceDetailDto, "id" | "invoiceNumber" | "status" | "clientOrgId" | "bank">;
  flags: Pick<InvoiceActionFlags, "canSendEmail" | "canSendReminderEmail">;
  orgLocale: string | null | undefined;
}

interface MailButtonProps {
  id: string;
  label: string;
  disabled: boolean;
  activeTooltip?: string;
  onClick: () => void;
}

function MailButton({ id, label, disabled, activeTooltip, onClick }: MailButtonProps) {
  const button = (
    <Button variant="outline" disabled={disabled} onClick={onClick}>
      <Mail className="h-4 w-4" />
      {label}
    </Button>
  );
  if (!disabled && !activeTooltip) return button;

  if (!disabled) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>{activeTooltip}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" tabIndex={0} aria-describedby={id}>
            {button}
          </span>
        </TooltipTrigger>
        <TooltipContent>{mailDisabledTooltip()}</TooltipContent>
      </Tooltip>
      <span id={id} className="sr-only">
        {mailDisabledTooltip()}
      </span>
    </TooltipProvider>
  );
}

export function MailActionButtons({ invoice, flags, orgLocale }: MailActionButtonsProps) {
  const { t } = useTranslation();
  const mailStatus = useMailStatus();
  const [mode, setMode] = useState<SendMode | null>(null);
  const disabled = isMailActionDisabled(mailStatus);

  if (!flags.canSendEmail && !flags.canSendReminderEmail) return null;

  return (
    <>
      {flags.canSendEmail && (
        <MailButton
          id="send-email-disabled-reason"
          label={t("invoice-payment:send.buttons.send")}
          disabled={disabled}
          onClick={() => setMode("invoice")}
        />
      )}
      {flags.canSendReminderEmail && (
        <MailButton
          id="send-reminder-disabled-reason"
          label={t("invoice-payment:send.buttons.remind")}
          disabled={disabled}
          activeTooltip={t("invoice-payment:send.buttons.remind_tooltip")}
          onClick={() => setMode("reminder")}
        />
      )}
      {mode !== null && (
        <SendInvoiceDialog
          mode={mode}
          invoice={invoice}
          orgLocale={orgLocale}
          open
          onOpenChange={(next) => {
            if (!next) setMode(null);
          }}
        />
      )}
    </>
  );
}
