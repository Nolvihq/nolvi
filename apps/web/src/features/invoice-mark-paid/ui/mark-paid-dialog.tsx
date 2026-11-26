import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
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
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { toast } from "@/shared/ui/sonner";
import { useMarkInvoicePaid } from "@/entities/invoice/api";
import { parisDate } from "@/entities/invoice/model";
import {
  PAYMENT_METHOD_OPTIONS,
  markPaidErrorMessage,
  markPaidSuccessMessage,
  todayParisYmd,
  toMarkPaidInput,
  validateMarkPaid,
  type MarkPaidErrors,
  type MarkPaidForm,
} from "../model";

// Confirmation irréversible du marquage manuel « payée » hors Stripe (D-13, C-04, C-12). Le serveur reste
// l'autorité (owner-only 403, déjà payée / avoir 409, date invalide 400). Le dialog reste ouvert pendant
// l'envoi et sur erreur de champ ; il se ferme après la réponse serveur (succès ou erreur), comme l'avoir.

const ERROR_CLASS = "mt-1 text-xs text-red-600";
const INVALID_BORDER = "border-red-400";
const DATE_ERROR_ID = "mark-paid-date-error";
const METHOD_ERROR_ID = "mark-paid-method-error";

interface MarkPaidDialogProps {
  invoice: Pick<InvoiceDetailDto, "id" | "invoiceNumber" | "issuedAt">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function initialForm(): MarkPaidForm {
  return { date: todayParisYmd(), method: "" };
}

export function MarkPaidDialog({ invoice, open, onOpenChange }: MarkPaidDialogProps) {
  const { t } = useTranslation();
  const { mutate, isPending } = useMarkInvoicePaid();
  const [form, setForm] = useState<MarkPaidForm>(initialForm);
  const [errors, setErrors] = useState<MarkPaidErrors>({});
  const dateRef = useRef<HTMLInputElement>(null);
  const today = todayParisYmd();
  const issuedOn = invoice.issuedAt ? parisDate(new Date(invoice.issuedAt)) : null;

  useEffect(() => {
    if (!open) return;
    setForm(initialForm());
    setErrors({});
  }, [open]);

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    onOpenChange(next);
  };

  const handleSubmit = (event: MouseEvent<HTMLButtonElement>) => {
    // Radix ferme l'AlertDialog au clic sur Action : on garde la main jusqu'à la réponse.
    event.preventDefault();
    if (isPending) return;
    const { date, method } = form;
    const found = validateMarkPaid(form, { today, issuedOn });
    if (Object.keys(found).length > 0 || method === "") {
      setErrors(found);
      return;
    }
    setErrors({});
    mutate(
      { id: invoice.id, input: toMarkPaidInput({ date, method }) },
      {
        onSuccess: () => {
          toast.success(markPaidSuccessMessage(invoice.invoiceNumber));
          onOpenChange(false);
        },
        onError: (error) => {
          toast.error(markPaidErrorMessage(error));
          onOpenChange(false);
        },
      },
    );
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dateRef.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>
            {invoice.invoiceNumber
              ? t("invoice-payment:mark_paid.title_numbered", { number: invoice.invoiceNumber })
              : t("invoice-payment:mark_paid.title_default")}
          </AlertDialogTitle>
          <AlertDialogDescription>{t("invoice-payment:mark_paid.description")}</AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-4">
          <div>
            <Label htmlFor="mark-paid-date" className="mb-1.5 block">
              {t("invoice-payment:mark_paid.date_label")}
            </Label>
            <Input
              ref={dateRef}
              id="mark-paid-date"
              type="date"
              value={form.date}
              min={issuedOn ?? undefined}
              max={today}
              disabled={isPending}
              aria-invalid={errors.date ? true : undefined}
              aria-describedby={errors.date ? DATE_ERROR_ID : undefined}
              className={errors.date ? INVALID_BORDER : undefined}
              onChange={(event) => setForm((current) => ({ ...current, date: event.target.value }))}
            />
            {errors.date && (
              <p id={DATE_ERROR_ID} className={ERROR_CLASS}>
                {errors.date}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="mark-paid-method" className="mb-1.5 block">
              {t("invoice-payment:mark_paid.method_label")}
            </Label>
            <Select
              value={form.method}
              disabled={isPending}
              onValueChange={(value) =>
                setForm((current) => ({ ...current, method: value as MarkPaidForm["method"] }))
              }
            >
              <SelectTrigger
                id="mark-paid-method"
                aria-invalid={errors.method ? true : undefined}
                aria-describedby={errors.method ? METHOD_ERROR_ID : undefined}
                className={errors.method ? INVALID_BORDER : undefined}
              >
                <SelectValue placeholder={t("invoice-payment:mark_paid.method_placeholder")} />
              </SelectTrigger>
              <SelectContent>
                {PAYMENT_METHOD_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.method && (
              <p id={METHOD_ERROR_ID} className={ERROR_CLASS}>
                {errors.method}
              </p>
            )}
          </div>
        </div>

        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p className="flex-1">{t("invoice-payment:mark_paid.link_notice")}</p>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              {t("invoice-payment:mark_paid.cancel")}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleSubmit}>
            <Button disabled={isPending || !form.date || !form.method} aria-busy={isPending}>
              {isPending ? t("invoice-payment:mark_paid.confirm_pending") : t("invoice-payment:mark_paid.confirm")}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
