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
import { isFrenchLegalCountry } from "@kessel/shared";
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
const DEFAULT_COUNTRY = "FR";
const OWNER_ONLY_HELP = "Modifiable par le propriétaire de l'organisation.";
const OWNER_TO_COMPLETE = "À compléter par le propriétaire de l'organisation.";
const PUBLIC_ENTITY_HELP =
  "Administration, collectivité ou établissement public. Un SIRET de 14 chiffres est alors requis pour émettre.";
const PUBLIC_SIRET_HELP = "14 chiffres (SIRET) obligatoires pour une entité publique.";
const ROUTING_HELP =
  "Laissez vide : le SIREN du client est utilisé. Renseignez une adresse spécifique déclarée par le client, par exemple SIREN_SIRET.";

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
    isPublicEntity: clientOrg.isPublicEntity ?? false,
    routingAddress: clientOrg.routingAddress ?? "",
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
        setError("siren", { type: "strict", message: OWNER_TO_COMPLETE });
      }
      if (blocking.length > 0) {
        blocking.forEach(([field, message], index) =>
          setError(field, { type: "strict", message }, { shouldFocus: index === 0 }),
        );
        return;
      }
    }
    const patch = toClientOrgPatch(values);
    // Champs légaux réservés à l'owner : jamais envoyés par un non-owner (le serveur répond 403 sinon).
    const body = isOwner ? patch : toNonOwnerClientOrgPatch(patch);
    mutate(body, {
      onSuccess: () => {
        toast.success("Organisation mise à jour.");
        close();
        onSaved?.();
      },
      onError: () => toast.error("Impossible de mettre à jour l'organisation. Réessayez."),
    });
  };

  function textField(
    field: "name" | "siren" | "street" | "postalCode" | "city" | "routingAddress",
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
          maxLength={field === "name" ? NAME_MAX_LENGTH : undefined}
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
            {OWNER_ONLY_HELP}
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
            isPublicEntity && isFrench
              ? PUBLIC_SIRET_HELP
              : "9 chiffres (SIREN) ou 14 chiffres (SIRET). Obligatoire pour les clients français.",
            { ownerOnly: true },
          )}

          <div className="flex flex-col">
            <Label htmlFor="client-org-country" className="mb-1.5">
              Pays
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
                    {c.code} — {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!isOwner && (
              <p id="client-org-country-owner-help" className="mt-1 text-xs text-slate-500">
                {OWNER_ONLY_HELP}
              </p>
            )}
            {errors.country && (
              <p role="alert" className="mt-1 text-xs text-red-600">
                {errors.country.message}
              </p>
            )}
          </div>

          {textField("street", "client-org-street", "Rue")}
          {textField("postalCode", "client-org-postal-code", "Code postal")}
          {textField("city", "client-org-city", "Ville")}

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
                  <Label htmlFor="client-org-public-entity">Entité publique</Label>
                </div>
                <p id="client-org-public-entity-help" className="mt-1 text-xs text-slate-500">
                  {PUBLIC_ENTITY_HELP}
                </p>
                {!isOwner && (
                  <p id="client-org-public-entity-owner-help" className="mt-1 text-xs text-slate-500">
                    {OWNER_ONLY_HELP}
                  </p>
                )}
              </div>
              {textField(
                "routingAddress",
                "client-org-routing-address",
                "Adresse de facturation électronique (facultatif)",
                ROUTING_HELP,
                { ownerOnly: true, mono: true },
              )}
            </>
          )}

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
