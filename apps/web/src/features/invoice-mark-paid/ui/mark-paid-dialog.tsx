import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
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
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { toast } from "@/shared/ui/sonner";
import { useMarkInvoicePaid } from "@/entities/invoice/api";
import { mutationErrorMessage, parisDate } from "@/entities/invoice/model";
import {
  MARK_PAID_CONFLICT_TOAST,
  MARK_PAID_GENERIC_ERROR_TOAST,
  MARK_PAID_INVALID_DATE_TOAST,
  MARK_PAID_OWNER_ONLY_TOAST,
  PAYMENT_METHOD_OPTIONS,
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

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;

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
  const { mutate, isPending } = useMarkInvoicePaid();
  const [form, setForm] = useState<MarkPaidForm>(initialForm);
  const [errors, setErrors] = useState<MarkPaidErrors>({});
  const dateRef = useRef<HTMLInputElement>(null);
  const label = invoice.invoiceNumber ?? "cette facture";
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
          toast.error(
            mutationErrorMessage(
              error,
              {
                [HTTP_FORBIDDEN]: MARK_PAID_OWNER_ONLY_TOAST,
                [HTTP_CONFLICT]: MARK_PAID_CONFLICT_TOAST,
                [HTTP_BAD_REQUEST]: MARK_PAID_INVALID_DATE_TOAST,
              },
              MARK_PAID_GENERIC_ERROR_TOAST,
            ),
          );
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
          <AlertDialogTitle>Marquer {label} comme payée ?</AlertDialogTitle>
          <AlertDialogDescription>
            Enregistrez un règlement reçu en dehors de Stripe. Cette action est irréversible : la facture passera
            à « Payée » et ne pourra pas revenir à « Émise ».
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-4">
          <div>
            <Label htmlFor="mark-paid-date" className="mb-1.5 block">
              Date de paiement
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
              Moyen de paiement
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
                <SelectValue placeholder="Choisir un moyen" />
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
          <p className="flex-1">Si un lien de paiement a déjà été envoyé au client, il sera désactivé.</p>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={isPending}>
              Ne pas marquer comme payée
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onClick={handleSubmit}>
            <Button disabled={isPending || !form.date || !form.method} aria-busy={isPending}>
              {isPending ? "Enregistrement…" : "Marquer comme payée"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
