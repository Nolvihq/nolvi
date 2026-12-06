import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { RefundDto } from "@nolvi/shared";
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
import { Textarea } from "@/shared/ui/textarea";
import { toast } from "@/shared/ui/sonner";
import { parisDate } from "@/entities/invoice/model";
import { useMarkRefundManual } from "@/entities/refund/api";
import {
  REFUND_METHOD_OPTIONS,
  markRefundedErrorMessage,
  todayParisYmd,
  toMarkRefundInput,
  validateMarkRefunded,
  type MarkRefundedErrors,
  type MarkRefundedForm,
} from "../model";

// Confirmation irréversible du remboursement fait hors Stripe (D-19, UI-SPEC S3) : MANUAL_DONE est terminal, Nolvi
// n'enverra plus de remboursement Stripe pour cet avoir. Le serveur reste l'autorité (owner-only 403, état changé 409,
// date hors bornes 400). Le dialog reste ouvert pendant l'envoi et sur erreur de champ ; il se ferme après la réponse
// serveur, comme « Marquer comme payée ». La carte est relue par le hook à la fin de la mutation (409 compris).

const ERROR_CLASS = "mt-1 text-xs text-red-600";
const INVALID_BORDER = "border-red-400";
const DATE_ERROR_ID = "mark-refunded-date-error";
const METHOD_ERROR_ID = "mark-refunded-method-error";
const NOTE_ERROR_ID = "mark-refunded-note-error";
const NOTICE_CLASS = "flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700";
const NOTE_ROWS = 3;

interface MarkRefundedDialogProps {
  refund: Pick<RefundDto, "creditNoteId" | "status">;
  creditNoteNumber: string;
  /** Date d'émission de l'avoir (ISO) : borne basse du champ date. */
  creditNoteIssuedAt: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function initialForm(): MarkRefundedForm {
  return { date: todayParisYmd(), method: "", note: "" };
}

function Notice({ children }: { children: string }) {
  return (
    <div role="status" className={NOTICE_CLASS}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="flex-1">{children}</p>
    </div>
  );
}

export function MarkRefundedDialog({
  refund,
  creditNoteNumber,
  creditNoteIssuedAt,
  open,
  onOpenChange,
}: MarkRefundedDialogProps) {
  const { t } = useTranslation();
  const { mutate, isPending } = useMarkRefundManual(refund.creditNoteId);
  const [form, setForm] = useState<MarkRefundedForm>(initialForm);
  const [errors, setErrors] = useState<MarkRefundedErrors>({});
  const dateRef = useRef<HTMLInputElement>(null);
  const today = todayParisYmd();
  const issuedOn = creditNoteIssuedAt ? parisDate(new Date(creditNoteIssuedAt)) : null;
  const showStripeStop = refund.status === "FAILED" || refund.status === "BLOCKED";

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
    const { date, method, note } = form;
    const found = validateMarkRefunded(form, { today, issuedOn });
    if (Object.keys(found).length > 0 || method === "") {
      setErrors(found);
      return;
    }
    setErrors({});
    mutate(toMarkRefundInput({ date, method, note }), {
      onSuccess: () => {
        toast.success(t("refund:toast.mark_ok"));
        onOpenChange(false);
      },
      onError: (error) => {
        toast.error(markRefundedErrorMessage(error));
        onOpenChange(false);
      },
    });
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
            {creditNoteNumber !== ""
              ? t("refund:mark.title_numbered", { number: creditNoteNumber })
              : t("refund:mark.title")}
          </AlertDialogTitle>
          <AlertDialogDescription>{t("refund:mark.description")}</AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-4">
          <div>
            <Label htmlFor="mark-refunded-date" className="mb-1.5 block">
              {t("refund:mark.date_label")}
            </Label>
            <Input
              ref={dateRef}
              id="mark-refunded-date"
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
            <Label htmlFor="mark-refunded-method" className="mb-1.5 block">
              {t("refund:mark.method_label")}
            </Label>
            <Select
              value={form.method}
              disabled={isPending}
              onValueChange={(value) => setForm((current) => ({ ...current, method: value as MarkRefundedForm["method"] }))}
            >
              <SelectTrigger
                id="mark-refunded-method"
                aria-invalid={errors.method ? true : undefined}
                aria-describedby={errors.method ? METHOD_ERROR_ID : undefined}
                className={errors.method ? INVALID_BORDER : undefined}
              >
                <SelectValue placeholder={t("refund:mark.method_placeholder")} />
              </SelectTrigger>
              <SelectContent>
                {REFUND_METHOD_OPTIONS.map((option) => (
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

          <div>
            <Label htmlFor="mark-refunded-note" className="mb-1.5 block">
              {t("refund:mark.note_label")}
            </Label>
            <Textarea
              id="mark-refunded-note"
              rows={NOTE_ROWS}
              maxLength={500}
              value={form.note}
              disabled={isPending}
              aria-invalid={errors.note ? true : undefined}
              aria-describedby={errors.note ? NOTE_ERROR_ID : undefined}
              className={`min-h-0 ${errors.note ? INVALID_BORDER : ""}`}
              onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))}
            />
            <p className="mt-1 text-xs text-slate-500">{t("refund:mark.note_help")}</p>
            {errors.note && (
              <p id={NOTE_ERROR_ID} className={ERROR_CLASS}>
                {errors.note}
              </p>
            )}
          </div>
        </div>

        <Notice>{t("refund:mark.irreversible")}</Notice>
        {showStripeStop && <Notice>{t("refund:mark.stripe_stop")}</Notice>}

        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              {t("refund:mark.cancel")}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleSubmit}>
            <Button disabled={isPending || !form.date || !form.method} aria-busy={isPending}>
              {isPending ? t("refund:mark.confirm_pending") : t("refund:mark.confirm")}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
