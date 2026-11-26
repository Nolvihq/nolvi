import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { formatDuration, parseDuration, validateMinutes, type TimeEntryViewDto } from "@kessel/shared";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";
import { cn } from "@/shared/lib/utils";
import { i18n } from "@/shared/i18n";
import { useUpdateTimeEntry } from "@/entities/time-entry/api";
import { DURATION_MESSAGES } from "@/entities/time-entry/model";

// Dialog « Modifier la saisie » (TIME-05, D-08, D-09, D-12). Durée saisie en texte libre (1:30, 1h30, 1,5),
// parsée par `parseDuration` de @kessel/shared ; les bornes serveur (1..1440) restent l'autorité (T-05-42).
// Une saisie REJECTED repasse en brouillon côté serveur à l'enregistrement.
// Messages zod : fonctions évaluées au parse, pour suivre la langue active.

const YMD_LENGTH = 10;
const DESCRIPTION_MAX = 2000;
const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const editEntrySchema = z.object({
  date: z.string().regex(YMD_PATTERN, { error: () => i18n.t("time:edit.date_invalid") }),
  duration: z.string().superRefine((value, ctx) => {
    const minutes = parseDuration(value);
    if (minutes === null) {
      ctx.addIssue({ code: "custom", message: DURATION_MESSAGES.invalid });
      return;
    }
    const check = validateMinutes(minutes);
    if (check !== "ok") ctx.addIssue({ code: "custom", message: DURATION_MESSAGES[check] });
  }),
  description: z.string().max(DESCRIPTION_MAX, { error: () => i18n.t("time:edit.description_max") }),
  billable: z.boolean(),
});

type EditEntryValues = z.infer<typeof editEntrySchema>;

function initialValues(entry: TimeEntryViewDto | null): EditEntryValues {
  return {
    date: entry ? entry.date.slice(0, YMD_LENGTH) : "",
    duration: entry ? formatDuration(entry.durationMinutes) : "",
    description: entry?.description ?? "",
    billable: entry?.billable ?? true,
  };
}

interface EditEntryDialogProps {
  entry: TimeEntryViewDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function EditEntryDialog({ entry, open, onOpenChange }: EditEntryDialogProps) {
  const { t } = useTranslation();
  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<EditEntryValues>({
    resolver: zodResolver(editEntrySchema),
    mode: "onBlur",
    defaultValues: initialValues(entry),
  });
  const updateEntry = useUpdateTimeEntry();

  useEffect(() => {
    if (open) reset(initialValues(entry));
  }, [open, entry, reset]);

  const close = () => onOpenChange(false);

  const onSubmit = (values: EditEntryValues) => {
    if (!entry) return;
    // Le schéma garantit une durée valide ; le `?? 0` ne sert qu'à satisfaire le type.
    const durationMinutes = parseDuration(values.duration) ?? 0;
    const description = values.description.trim() === "" ? null : values.description;
    updateEntry.mutate(
      {
        id: entry.id,
        patch: { date: values.date, durationMinutes, description, billable: values.billable },
      },
      { onSuccess: close },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("time:edit.title")}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col">
            <Label htmlFor="edit-entry-date" className="mb-1.5">
              {t("time:edit.date")}
            </Label>
            <Input
              id="edit-entry-date"
              type="date"
              {...register("date")}
              className={cn(errors.date && "border-red-400")}
            />
            {errors.date && <p className="mt-1 text-xs text-red-600">{errors.date.message}</p>}
          </div>

          <div className="flex flex-col">
            <Label htmlFor="edit-entry-duration" className="mb-1.5">
              {t("time:edit.duration")}
            </Label>
            <Input
              id="edit-entry-duration"
              type="text"
              inputMode="decimal"
              {...register("duration")}
              className={cn(errors.duration && "border-red-400")}
            />
            {errors.duration && <p className="mt-1 text-xs text-red-600">{errors.duration.message}</p>}
          </div>

          <div className="flex flex-col">
            <Label htmlFor="edit-entry-description" className="mb-1.5">
              {t("time:edit.description")}
            </Label>
            <Textarea
              id="edit-entry-description"
              {...register("description")}
              className={cn("min-h-[96px]", errors.description && "border-red-400")}
            />
            {errors.description && (
              <p className="mt-1 text-xs text-red-600">{errors.description.message}</p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Controller
              control={control}
              name="billable"
              render={({ field }) => (
                <Checkbox
                  id="edit-entry-billable"
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  onBlur={field.onBlur}
                />
              )}
            />
            <Label htmlFor="edit-entry-billable">{t("time:edit.billable")}</Label>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={updateEntry.isPending}>
              {t("time:edit.close")}
            </Button>
            <Button type="submit" disabled={updateEntry.isPending}>
              {updateEntry.isPending ? t("time:edit.saving") : t("time:edit.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
