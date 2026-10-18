import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { toast } from "@/shared/ui/sonner";
import { cn } from "@/shared/lib/utils";
import { EU_COUNTRIES } from "@/shared/lib/countries";
import { useUpdateClientOrg } from "@/entities/client-org/api";
import {
  clientOrgEditSchema,
  issuableClientErrors,
  toClientOrgPatch,
  type ClientOrgEditValues,
} from "@/entities/legal/model";

// Dialog « Modifier l'organisation » (feature `client-org-edit`, Phase 6 D-13 / INVUI-04).
// Validation souple par défaut (nom + format/Luhn SIREN). En mode `strict` (ouvert depuis la checklist
// d'émission, B-09), les champs requis à l'émission bloquent aussi l'enregistrement.
// L'autorité reste le serveur (DTO + forOrg) ; la validation web est de l'UX.

const NAME_MAX_LENGTH = 100;
const DEFAULT_COUNTRY = "FR";

export interface EditableClientOrg {
  id: string;
  name: string;
  siren: string | null;
  country: string;
  street: string | null;
  postalCode: string | null;
  city: string | null;
}

interface ClientOrgEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientOrg: EditableClientOrg;
  strict?: boolean;
  onSaved?: () => void;
}

function toDefaults(clientOrg: EditableClientOrg): ClientOrgEditValues {
  return {
    name: clientOrg.name,
    siren: clientOrg.siren ?? "",
    country: clientOrg.country || DEFAULT_COUNTRY,
    street: clientOrg.street ?? "",
    postalCode: clientOrg.postalCode ?? "",
    city: clientOrg.city ?? "",
  };
}

export function ClientOrgEditDialog({
  open,
  onOpenChange,
  clientOrg,
  strict = false,
  onSaved,
}: ClientOrgEditDialogProps) {
  const {
    register,
    handleSubmit,
    reset,
    setValue,
    setError,
    watch,
    formState: { errors },
  } = useForm<ClientOrgEditValues>({
    resolver: zodResolver(clientOrgEditSchema),
    mode: "onBlur",
    defaultValues: toDefaults(clientOrg),
  });

  // Re-synchronise le formulaire à chaque ouverture avec les données courantes.
  useEffect(() => {
    if (!open) return;
    reset(toDefaults(clientOrg));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reset]);

  const { mutate, isPending } = useUpdateClientOrg(clientOrg.id);
  const country = watch("country");
  const countryOptions = EU_COUNTRIES.some((c) => c.code === country)
    ? EU_COUNTRIES
    : [...EU_COUNTRIES, { code: country, label: country }];

  const close = () => onOpenChange(false);

  const onSubmit = (values: ClientOrgEditValues) => {
    if (strict) {
      const strictErrors = issuableClientErrors({
        country: values.country,
        siren: values.siren ?? "",
        street: values.street ?? "",
        postalCode: values.postalCode ?? "",
        city: values.city ?? "",
      });
      const entries = Object.entries(strictErrors) as [
        "siren" | "street" | "postalCode" | "city",
        string,
      ][];
      if (entries.length > 0) {
        entries.forEach(([field, message], index) =>
          setError(field, { type: "strict", message }, { shouldFocus: index === 0 }),
        );
        return;
      }
    }
    mutate(toClientOrgPatch(values), {
      onSuccess: () => {
        toast.success("Organisation mise à jour.");
        close();
        onSaved?.();
      },
      onError: () => toast.error("Impossible de mettre à jour l'organisation. Réessayez."),
    });
  };

  function textField(
    field: "name" | "siren" | "street" | "postalCode" | "city",
    id: string,
    label: string,
    help?: string,
  ) {
    const error = errors[field]?.message;
    const describedBy = [help ? `${id}-help` : null, error ? `${id}-error` : null]
      .filter(Boolean)
      .join(" ");
    return (
      <div className="flex flex-col">
        <Label htmlFor={id} className="mb-1.5">
          {label}
        </Label>
        <Input
          id={id}
          {...register(field)}
          className={cn(error && "border-red-400")}
          maxLength={field === "name" ? NAME_MAX_LENGTH : undefined}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={describedBy || undefined}
        />
        {help && (
          <p id={`${id}-help`} className="mt-1 text-xs text-slate-500">
            {help}
          </p>
        )}
        {error && (
          <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-red-600">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Modifier l'organisation</DialogTitle>
        </DialogHeader>

        <form
          onSubmit={handleSubmit(onSubmit)}
          className="flex flex-col gap-4"
          noValidate
          aria-busy={isPending}
        >
          {textField("name", "client-org-name", "Nom")}
          {textField(
            "siren",
            "client-org-siren",
            "SIREN / SIRET",
            "9 chiffres (SIREN) ou 14 chiffres (SIRET). Obligatoire pour les clients français.",
          )}

          <div className="flex flex-col">
            <Label htmlFor="client-org-country" className="mb-1.5">
              Pays
            </Label>
            <Select
              value={country}
              onValueChange={(value) => setValue("country", value, { shouldDirty: true })}
              disabled={isPending}
            >
              <SelectTrigger id="client-org-country" aria-invalid={errors.country ? "true" : undefined}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {countryOptions.map((c) => (
                  <SelectItem key={c.code} value={c.code}>
                    {c.code} — {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.country && (
              <p role="alert" className="mt-1 text-xs text-red-600">
                {errors.country.message}
              </p>
            )}
          </div>

          {textField("street", "client-org-street", "Rue")}
          {textField("postalCode", "client-org-postal-code", "Code postal")}
          {textField("city", "client-org-city", "Ville")}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={isPending}>
              Fermer sans enregistrer
            </Button>
            <Button type="submit" disabled={isPending} aria-busy={isPending}>
              {isPending ? "Enregistrement…" : "Enregistrer l'organisation"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
