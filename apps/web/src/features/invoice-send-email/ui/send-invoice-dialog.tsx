import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { InvoiceDetailDto } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { toast } from "@/shared/ui/sonner";
import { BankFreshnessNotice } from "@/entities/bank/ui/bank-freshness-notice";
import { useContacts } from "@/entities/contact/api";
import { useSendInvoiceEmail, useSendReminderEmail } from "@/entities/invoice/api";
import { defaultMailLocale, isValidEmail, type MailLocale } from "@/entities/mail/model";
import {
  LOCALE_OPTIONS,
  initialRecipient,
  invoiceSentToast,
  recipientOptions,
  reminderSentToast,
  sendDialogCopy,
  sendErrorMessage,
  validateSendForm,
  type SendFormErrors,
  type SendMode,
} from "../model";

// Envoi de la facture ou relance par email (D-06.2/D-06.3, UI-SPEC Surface 3). Le serveur reste l'autorité
// (rôle, SMTP 409, PDF 413). Non fermable pendant l'envoi (T-01-56). Le lien de paiement n'apparaît jamais ici.

const DESCRIPTION_ID = "send-invoice-description";
const RECIPIENT_ID = "send-invoice-to";
const RECIPIENT_HELP_ID = "send-invoice-to-help";
const RECIPIENT_ERROR_ID = "send-invoice-to-error";
const LOCALE_ID = "send-invoice-locale";
const DATALIST_ID = "send-invoice-contacts";

interface SendInvoiceDialogProps {
  mode: SendMode;
  invoice: Pick<InvoiceDetailDto, "id" | "invoiceNumber" | "status" | "clientOrgId" | "bank">;
  orgLocale: string | null | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SendInvoiceDialog({ mode, invoice, orgLocale, open, onOpenChange }: SendInvoiceDialogProps) {
  const { t } = useTranslation();
  const sendInvoice = useSendInvoiceEmail();
  const sendReminder = useSendReminderEmail();
  const { data: contacts = [] } = useContacts();
  const options = recipientOptions(contacts, invoice.clientOrgId);
  const [to, setTo] = useState("");
  const [locale, setLocale] = useState<MailLocale>(() => defaultMailLocale(orgLocale));
  const [errors, setErrors] = useState<SendFormErrors>({});
  const inputRef = useRef<HTMLInputElement>(null);

  const isPending = sendInvoice.isPending || sendReminder.isPending;
  const number = invoice.invoiceNumber ?? "";
  const copy = sendDialogCopy(mode, { number, paid: invoice.status === "PAID" });
  const optionsKey = options.join("|");

  // Réinitialisation à chaque ouverture ; les contacts arrivés plus tard ne réécrasent pas une saisie.
  useEffect(() => {
    if (!open) return;
    setTo(initialRecipient(options));
    setLocale(defaultMailLocale(orgLocale));
    setErrors({});
  }, [open]);

  useEffect(() => {
    if (open) setTo((current) => (current === "" ? initialRecipient(options) : current));
  }, [optionsKey]);

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    onOpenChange(next);
  };

  const validate = (): boolean => {
    const found = validateSendForm({ to, locale });
    setErrors(found);
    if (found.to) inputRef.current?.focus();
    return !found.to;
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isPending || !validate()) return;
    const recipient = to.trim();
    const mutation = mode === "invoice" ? sendInvoice : sendReminder;
    mutation.mutate(
      { id: invoice.id, to: recipient, locale },
      {
        onSuccess: () => {
          toast.success(mode === "invoice" ? invoiceSentToast(number, recipient) : reminderSentToast(recipient));
          onOpenChange(false);
        },
        onError: (error) => toast.error(sendErrorMessage(error, mode)),
      },
    );
  };

  const helpText =
    options.length > 0 ? t("invoice-payment:send.recipient.help") : t("invoice-payment:send.recipient.help_empty");

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-md"
        aria-describedby={DESCRIPTION_ID}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <p id={DESCRIPTION_ID} className="text-sm text-slate-600">
            {copy.description}
          </p>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
          {mode === "reminder" && <BankFreshnessNotice bank={invoice.bank} variant="reminder" />}
          <div>
            <Label htmlFor={RECIPIENT_ID} className="mb-1.5 block">
              {t("invoice-payment:send.recipient.label")}
            </Label>
            <Input
              ref={inputRef}
              id={RECIPIENT_ID}
              type="email"
              list={DATALIST_ID}
              value={to}
              placeholder={t("invoice-payment:send.recipient.placeholder")}
              disabled={isPending}
              aria-invalid={errors.to ? true : undefined}
              aria-describedby={errors.to ? `${RECIPIENT_HELP_ID} ${RECIPIENT_ERROR_ID}` : RECIPIENT_HELP_ID}
              className={errors.to ? "border-red-400" : undefined}
              onChange={(event) => setTo(event.target.value)}
              onBlur={() => {
                if (to !== "") setErrors(validateSendForm({ to, locale }));
              }}
            />
            <datalist id={DATALIST_ID}>
              {options.map((email) => (
                <option key={email} value={email} />
              ))}
            </datalist>
            <p id={RECIPIENT_HELP_ID} className="mt-1 text-xs text-slate-500">
              {helpText}
            </p>
            {errors.to && (
              <p id={RECIPIENT_ERROR_ID} className="mt-1 text-xs text-red-600">
                {errors.to}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor={LOCALE_ID} className="mb-1.5 block">
              {t("invoice-payment:send.locale_label")}
            </Label>
            <Select value={locale} disabled={isPending} onValueChange={(value) => setLocale(value as MailLocale)}>
              <SelectTrigger id={LOCALE_ID} className="h-10">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LOCALE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <p className="text-xs text-slate-500">{copy.summary}</p>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={isPending} onClick={() => handleOpenChange(false)}>
              {t("invoice-payment:send.cancel")}
            </Button>
            <Button type="submit" disabled={isPending || !isValidEmail(to)} aria-busy={isPending}>
              {isPending ? copy.pending : copy.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
