import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { zodResolver } from "@hookform/resolvers/zod";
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
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { isFrenchLegalCountry } from "@nolvi/shared";
import { useUpdateClientOrg } from "@/entities/client-org/api";
import {
  clientOrgEditSchema,
  issuableClientErrors,
  toClientOrgPatch,
  toNonOwnerClientOrgPatch,
  type ClientOrgEditValues,
} from "@/entities/legal/model";

// Dialog « Modifier l'organisation » (feature `client-org-edit`, Phase 6 D-13 / INVUI-04).
// Validation souple par défaut (nom + format/Luhn SIREN). En mode `strict` (ouvert depuis la checklist
// d'émission, B-09), les champs requis à l'émission bloquent aussi l'enregistrement.
// L'autorité reste le serveur (DTO + forOrg) ; la validation web est de l'UX.

const NAME_MAX_LENGTH = 100;
const SERVICE_CODE_MAX_LENGTH = 100;
const DEFAULT_COUNTRY = "FR";

export interface EditableClientOrg {
  id: string;
  name: string;
  siren: string | null;
  country: string;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  isPublicEntity?: boolean;
  routingAddress?: string | null;
  serviceCode?: string | null;
}

interface ClientOrgEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientOrg: EditableClientOrg;
  strict?: boolean;
  onSaved?: () => void;
}

function maxLengthOf(field: string): number | undefined {
  if (field === "name") return NAME_MAX_LENGTH;
  if (field === "serviceCode") return SERVICE_CODE_MAX_LENGTH;
  return undefined;
}

function toDefaults(clientOrg: EditableClientOrg): ClientOrgEditValues {
  return {
    name: clientOrg.name,
    siren: clientOrg.siren ?? "",
    country: clientOrg.country || DEFAULT_COUNTRY,
    street: clientOrg.street ?? "",
    postalCode: clientOrg.postalCode ?? "",
    city: clientOrg.city ?? "",
    isPublicEntity: clientOrg.isPublicEntity ?? false,
    routingAddress: clientOrg.routingAddress ?? "",
    serviceCode: clientOrg.serviceCode ?? "",
  };
}

export function ClientOrgEditDialog({
  open,
  onOpenChange,
  clientOrg,
  strict = false,
  onSaved,
}: ClientOrgEditDialogProps) {
  const { t } = useTranslation();
  const ownerOnlyHelp = t("organisations:edit.help.owner_only");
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
    // clientOrg hors dépendances : un refetch ne doit pas écraser la saisie en cours.
  }, [open, reset]);

  const { mutate, isPending } = useUpdateClientOrg(clientOrg.id);
  const { isOwner } = useIsOwner();
  const country = watch("country");
  const isPublicEntity = watch("isPublicEntity");
  const isFrench = isFrenchLegalCountry(country);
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
        isPublicEntity: values.isPublicEntity,
      });
      const entries = Object.entries(strictErrors) as [
        "siren" | "street" | "postalCode" | "city",
        string,
      ][];
      // Non-owner : le champ SIREN/SIRET est désactivé, on l'annonce sans le focaliser et sans bloquer le reste.
      const blocking = isOwner ? entries : entries.filter(([field]) => field !== "siren");
      if (!isOwner && entries.length > blocking.length) {
        setError("siren", { type: "strict", message: t("organisations:edit.help.owner_to_complete") });
      }
      if (blocking.length > 0) {
        blocking.forEach(([field, message], index) =>
          setError(field, { type: "strict", message }, { shouldFocus: index === 0 }),
        );
        return;
      }
    }
    const patch = toClientOrgPatch(values, clientOrg.serviceCode);
    // Champs légaux réservés à l'owner : jamais envoyés par un non-owner (le serveur répond 403 sinon).
    const body = isOwner ? patch : toNonOwnerClientOrgPatch(patch);
    mutate(body, {
      onSuccess: () => {
        toast.success(t("organisations:edit.toast.saved"));
        close();
        onSaved?.();
      },
      onError: () => toast.error(t("organisations:edit.toast.failed")),
    });
  };

  function textField(
    field: "name" | "siren" | "street" | "postalCode" | "city" | "routingAddress" | "serviceCode",
    id: string,
    label: string,
    help?: string,
    options: { ownerOnly?: boolean; mono?: boolean } = {},
  ) {
    const error = errors[field]?.message;
    const locked = options.ownerOnly === true && !isOwner;
    const ownerHelpId = `${id}-owner-help`;
    const describedBy = [
      help ? `${id}-help` : null,
      locked ? ownerHelpId : null,
      error ? `${id}-error` : null,
    ]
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
          className={cn(options.mono && "font-mono tabular-nums", error && "border-red-400")}
          disabled={locked}
          maxLength={maxLengthOf(field)}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={describedBy || undefined}
        />
        {help && (
          <p id={`${id}-help`} className="mt-1 text-xs text-slate-500">
            {help}
          </p>
        )}
        {locked && (
          <p id={ownerHelpId} className="mt-1 text-xs text-slate-500">
            {ownerOnlyHelp}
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
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("organisations:edit.title")}</DialogTitle>
        </DialogHeader>

        <form
          onSubmit={handleSubmit(onSubmit)}
          className="flex flex-col gap-4"
          noValidate
          aria-busy={isPending}
        >
          {textField("name", "client-org-name", t("organisations:edit.field.name"))}
          {textField(
            "siren",
            "client-org-siren",
            t("organisations:edit.field.siren"),
            isPublicEntity && isFrench ? t("organisations:edit.help.public_siret") : t("organisations:edit.help.siren"),
            { ownerOnly: true },
          )}

          <div className="flex flex-col">
            <Label htmlFor="client-org-country" className="mb-1.5">
              {t("organisations:edit.field.country")}
            </Label>
            <Select
              value={country}
              onValueChange={(value) => setValue("country", value, { shouldDirty: true })}
              disabled={isPending || !isOwner}
            >
              <SelectTrigger
                id="client-org-country"
                aria-invalid={errors.country ? "true" : undefined}
                aria-describedby={!isOwner ? "client-org-country-owner-help" : undefined}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {countryOptions.map((c) => (
                  <SelectItem key={c.code} value={c.code}>
                    {c.code} · {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!isOwner && (
              <p id="client-org-country-owner-help" className="mt-1 text-xs text-slate-500">
                {ownerOnlyHelp}
              </p>
            )}
            {errors.country && (
              <p role="alert" className="mt-1 text-xs text-red-600">
                {errors.country.message}
              </p>
            )}
          </div>

          {textField("street", "client-org-street", t("organisations:edit.field.street"))}
          {textField("postalCode", "client-org-postal-code", t("organisations:edit.field.postal_code"))}
          {textField("city", "client-org-city", t("organisations:edit.field.city"))}

          {isFrench && (
            <>
              <div className="flex flex-col">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="client-org-public-entity"
                    checked={isPublicEntity}
                    onCheckedChange={(checked) => setValue("isPublicEntity", checked, { shouldDirty: true })}
                    disabled={isPending || !isOwner}
                    aria-describedby={
                      ["client-org-public-entity-help", !isOwner ? "client-org-public-entity-owner-help" : null]
                        .filter(Boolean)
                        .join(" ")
                    }
                  />
                  <Label htmlFor="client-org-public-entity">{t("organisations:edit.field.public_entity")}</Label>
                </div>
                <p id="client-org-public-entity-help" className="mt-1 text-xs text-slate-500">
                  {t("organisations:edit.help.public_entity")}
                </p>
                {!isOwner && (
                  <p id="client-org-public-entity-owner-help" className="mt-1 text-xs text-slate-500">
                    {ownerOnlyHelp}
                  </p>
                )}
              </div>
              {textField(
                "routingAddress",
                "client-org-routing-address",
                t("organisations:edit.field.routing_address"),
                t("organisations:edit.help.routing"),
                { ownerOnly: true, mono: true },
              )}
              {isPublicEntity &&
                textField(
                  "serviceCode",
                  "client-org-service-code",
                  t("organisations:edit.field.service_code"),
                  t("organisations:edit.help.service_code"),
                  { ownerOnly: true, mono: true },
                )}
            </>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={isPending}>
              {t("organisations:edit.close")}
            </Button>
            <Button type="submit" disabled={isPending} aria-busy={isPending}>
              {isPending ? t("organisations:edit.saving") : t("organisations:edit.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
