import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { InvoiceBankInfoDto } from "@nolvi/shared";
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
import { BankFreshnessNotice } from "@/entities/bank/ui/bank-freshness-notice";
import { useRecordReminder } from "@/entities/invoice/api";

// Relance en mode "record-only" (B-13) : aucune notification n'est envoyée, la copie le dit explicitement
// (T-6-50). Ouvert à tout membre non-viewer ; le serveur reste l'autorité.

interface ReminderDialogProps {
  invoiceId: string;
  /** État bancaire calculé par le serveur : affiché avant la confirmation, ne bloque jamais la relance. */
  bank: InvoiceBankInfoDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ReminderDialog({ invoiceId, bank, open, onOpenChange }: ReminderDialogProps) {
  const { t } = useTranslation();
  const { mutate, isPending } = useRecordReminder();

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    onOpenChange(next);
  };

  const handleRecord = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (isPending) return;
    mutate(invoiceId, {
      onSuccess: (updated) => {
        toast.success(t("invoice-payment:reminder.recorded", { count: updated.reminderCount }));
        onOpenChange(false);
      },
      onError: () => {
        toast.error(t("invoice-payment:reminder.error"));
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("invoice-payment:reminder.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("invoice-payment:reminder.description")}</AlertDialogDescription>
        </AlertDialogHeader>
        <BankFreshnessNotice bank={bank} variant="reminder" />
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              {t("invoice-payment:reminder.cancel")}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleRecord}>
            <Button disabled={isPending} aria-busy={isPending}>
              {isPending ? t("invoice-payment:reminder.confirm_pending") : t("invoice-payment:reminder.confirm")}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
