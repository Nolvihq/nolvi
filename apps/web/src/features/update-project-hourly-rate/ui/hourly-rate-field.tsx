import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { toast } from "@/shared/ui/sonner";
import { useUpdateProjectHourlyRate } from "@/entities/project/api";
import {
  hourlyRateSuccessMessage,
  isHourlyRateUnchanged,
  parseHourlyRate,
  type Project,
} from "@/entities/project/model";
import { mutationErrorMessage } from "@/entities/invoice/model";

// HourlyRateField — couche `features/update-project-hourly-rate` (FSD), owner uniquement (D-02).
// Valeur = chaîne, jamais Number. Validation UX au blur et au submit (parseHourlyRate) ; l'autorité reste
// le serveur (DTO + @OrgRoles owner). Copie : 07-UI-SPEC §Fiche projet.

const HTTP_FORBIDDEN = 403;
const INPUT_ID = "project-hourly-rate";
const HELP_ID = "project-hourly-rate-help";
const ERROR_ID = "project-hourly-rate-error";

interface HourlyRateFieldProps {
  project: Project;
}

export function HourlyRateField({ project }: HourlyRateFieldProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState(project.hourlyRate);
  const [error, setError] = useState<string | null>(null);
  const { mutate, isPending } = useUpdateProjectHourlyRate(project.id);

  // Le champ reflète la valeur serveur après enregistrement / refetch.
  useEffect(() => {
    setValue(project.hourlyRate);
    setError(null);
  }, [project.hourlyRate]);

  const unchanged = isHourlyRateUnchanged(project.hourlyRate, value);

  const validate = (): string | null => {
    const parsed = parseHourlyRate(value);
    setError(parsed.ok ? null : parsed.error);
    return parsed.ok ? parsed.value : null;
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const hourlyRate = validate();
    if (hourlyRate === null || unchanged) return;
    mutate(
      { hourlyRate },
      {
        onSuccess: () => toast.success(hourlyRateSuccessMessage(project.hourlyRate, hourlyRate)),
        onError: (err) =>
          toast.error(
            mutationErrorMessage(
              err,
              { [HTTP_FORBIDDEN]: t("projects:hourly_rate.forbidden") },
              t("projects:hourly_rate.save_error"),
            ),
          ),
      },
    );
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-2">
      <Label htmlFor={INPUT_ID}>{t("projects:hourly_rate.label")}</Label>
      <div className="flex flex-wrap items-end gap-2">
        <Input
          id={INPUT_ID}
          inputMode="decimal"
          autoComplete="off"
          value={value}
          disabled={isPending}
          onChange={(e) => setValue(e.target.value)}
          onBlur={validate}
          aria-invalid={error !== null}
          aria-describedby={error ? `${HELP_ID} ${ERROR_ID}` : HELP_ID}
          className={`h-10 w-32 text-right tabular-nums ${error ? "border-red-400" : ""}`}
        />
        <span aria-hidden="true" className="pb-2 text-sm text-slate-500">
          {t("projects:hourly_rate.unit")}
        </span>
        <Button type="submit" variant="outline" size="sm" disabled={isPending || unchanged}>
          {isPending ? t("common:actions.saving") : t("projects:hourly_rate.submit")}
        </Button>
      </div>
      {error && (
        <p id={ERROR_ID} className="text-xs text-red-600">
          {error}
        </p>
      )}
      <p id={HELP_ID} className="text-xs text-slate-500">
        {t("projects:hourly_rate.help")}
      </p>
    </form>
  );
}
