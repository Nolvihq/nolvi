import { useEffect, useState } from "react";
import { AlertTriangle, Scale } from "lucide-react";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { PageError } from "@/shared/ui/page-states";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { cn } from "@/shared/lib/utils";
import { EU_COUNTRIES } from "@/shared/lib/countries";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { TestEmailCard } from "@/features/test-email/ui/test-email-card";
import { useOrgLegalIdentity, useUpdateOrgLegalIdentity } from "@/entities/legal/api";
import type { OrgLegalIdentity } from "@/entities/legal/api";
import {
  CONTACT_EMAIL_INVALID_MESSAGE,
  CONTACT_EMAIL_MISSING_HINT,
  canToggleVatOnDebits,
  isLegacySiren,
  isValidContactEmail,
  normalizeSiren,
  toSellerSettingsPatch,
  validateSellerLegalForm,
  validateSellerSiret,
  type SellerLegalForm,
} from "@/entities/legal/model";
import { OPERATION_CATEGORY_LABEL, deriveSiren, type OperationCategory } from "@kessel/shared";

// SettingsLegalPage — page /settings/legal (Phase 6, D-12 / INVUI-04 ; phase 2 v1.3 : SIRET et réforme).
// Identité légale vendeur (SIRET + adresse + options de la réforme) : owner-only. UX fail-closed
// (useIsOwner) ; l'autorité reste le serveur (PATCH /orgs/me/settings -> 403 pour un non-owner, DTO).

const DEFAULT_COUNTRY = "FR";
const DEFAULT_CATEGORY: OperationCategory = "SERVICES";
const CATEGORY_OPTIONS = Object.keys(OPERATION_CATEGORY_LABEL) as OperationCategory[];

const SIRET_HELP = "14 chiffres. Les espaces sont ignorés. Le SIREN en est déduit automatiquement.";
const LEGACY_SIREN_WARNING =
  "Votre SIREN est enregistré sur 9 chiffres. Saisissez le SIRET complet (14 chiffres) pour pouvoir émettre.";
const CATEGORY_HELP = "Appliquée aux nouveaux brouillons. Modifiable facture par facture jusqu'à l'émission.";
const VAT_ON_DEBITS_LABEL = "Option pour le paiement de la TVA d'après les débits";
const VAT_ON_DEBITS_HELP =
  "La mention figure sur les factures de prestation de services et de biens et services. Elle est figée à l'émission : un changement ne touche pas les factures déjà émises.";
const VAT_ON_DEBITS_DISABLED_HELP = "Indisponible en franchise en base de TVA.";
const ROUTING_HELP =
  "Laissez vide : votre SIREN est utilisé. Renseignez une adresse spécifique déclarée dans l'annuaire, par exemple SIREN_SIRET.";

type TextField = "siret" | "legalStreet" | "legalPostalCode" | "legalCity" | "routingAddress";

type FormErrors =Partial<Record<keyof SellerLegalForm, string>>;

const FIELD_IDS: Record<keyof SellerLegalForm, string> = {
  siret: "legal-siret",
  legalStreet: "legal-street",
  legalPostalCode: "legal-postal-code",
  legalCity: "legal-city",
  legalCountry: "legal-country",
  defaultOperationCategory: "legal-default-category",
  vatOnDebits: "legal-vat-on-debits",
  routingAddress: "legal-routing-address",
};

const CONTACT_EMAIL_ID = "legal-contact-email";
const CONTACT_EMAIL_HELP =
  "Affiché aux clients sur les liens expirés et utilisé comme adresse de réponse des emails.";
const CONTACT_EMAIL_PLACEHOLDER = "contact@votre-agence.fr";

// Ordre de focus au submit (champs validés par validateSellerLegalForm).
const FIELD_ORDER: readonly (keyof SellerLegalForm)[] = [
  "siret",
  "legalStreet",
  "legalPostalCode",
  "legalCity",
  "legalCountry",
  "routingAddress",
];

const DIRTY_FIELDS: readonly (keyof SellerLegalForm)[] = [
  ...FIELD_ORDER,
  "defaultOperationCategory",
  "vatOnDebits",
];

function toFormValues(initial: OrgLegalIdentity): SellerLegalForm {
  return {
    siret: initial.siret ?? "",
    legalStreet: initial.legalStreet ?? "",
    legalPostalCode: initial.legalPostalCode ?? "",
    legalCity: initial.legalCity ?? "",
    legalCountry: initial.legalCountry ?? DEFAULT_COUNTRY,
    defaultOperationCategory: initial.defaultOperationCategory ?? DEFAULT_CATEGORY,
    vatOnDebits: initial.vatOnDebits ?? false,
    routingAddress: initial.routingAddress ?? "",
  };
}

function normalizeValues(values: SellerLegalForm): SellerLegalForm {
  return {
    siret: normalizeSiren(values.siret),
    legalStreet: values.legalStreet.trim(),
    legalPostalCode: values.legalPostalCode.trim(),
    legalCity: values.legalCity.trim(),
    legalCountry: values.legalCountry.trim().toUpperCase(),
    defaultOperationCategory: values.defaultOperationCategory,
    vatOnDebits: values.vatOnDebits,
    routingAddress: values.routingAddress.trim(),
  };
}

function isSameValues(a: SellerLegalForm, b: SellerLegalForm): boolean {
  return DIRTY_FIELDS.every((field) => a[field] === b[field]);
}

function SkeletonForm() {
  return (
    <div className="flex max-w-xl flex-col gap-6" aria-hidden="true">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-10 w-full" />
        </div>
      ))}
      <Skeleton className="h-10 w-48" />
    </div>
  );
}

function ForbiddenCard() {
  return (
    <div className="flex max-w-xl flex-col items-center gap-2 rounded-lg border border-slate-200 bg-white p-4 text-center">
      <Scale className="h-10 w-10 text-slate-300" aria-hidden="true" />
      <h2 className="text-sm font-semibold text-slate-900">Accès réservé</h2>
      <p className="text-sm text-slate-500">
        Cette page est réservée au propriétaire de l'organisation.
      </p>
    </div>
  );
}

interface FieldErrorProps {
  id: string;
  message?: string;
}

function FieldError({ id, message }: FieldErrorProps) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs text-red-600">
      {message}
    </p>
  );
}

interface LegalFormProps {
  initial: OrgLegalIdentity;
}

function LegalForm({ initial }: LegalFormProps) {
  const { mutate: update, isPending } = useUpdateOrgLegalIdentity();
  const baseline = normalizeValues(toFormValues(initial));

  const [values, setValues] = useState<SellerLegalForm>(() => toFormValues(initial));
  const [errors, setErrors] = useState<FormErrors>({});
  const savedContactEmail = initial.contactEmail ?? "";
  const [contactEmail, setContactEmail] = useState(savedContactEmail);
  const [contactEmailError, setContactEmailError] = useState<string | null>(null);

  // Resync si les données serveur changent (refetch après enregistrement).
  useEffect(() => {
    setValues(toFormValues(initial));
    setErrors({});
    setContactEmail(savedContactEmail);
    setContactEmailError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    savedContactEmail,
    initial.siret,
    initial.legalStreet,
    initial.legalPostalCode,
    initial.legalCity,
    initial.legalCountry,
    initial.defaultOperationCategory,
    initial.vatOnDebits,
    initial.routingAddress,
  ]);

  const isLegacy = isLegacySiren(initial.siret ?? "");
  const canToggleDebits = canToggleVatOnDebits(initial.vatRegime);
  const siretIsValid = validateSellerSiret(values.siret) === null;
  const derivedSiren = siretIsValid ? deriveSiren(normalizeSiren(values.siret)) : null;

  const isDirty =
    !isSameValues(normalizeValues(values), baseline) || contactEmail.trim() !== savedContactEmail.trim();

  function setField<K extends keyof SellerLegalForm>(field: K, value: SellerLegalForm[K]) {
    setValues((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
  }

  function validateField(field: keyof SellerLegalForm) {
    const message = validateSellerLegalForm(values, initial.siret ?? null)[field];
    setErrors((prev) => ({ ...prev, [field]: message }));
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const found = validateSellerLegalForm(values, initial.siret ?? null);
    setErrors(found);
    const contactInvalid = !isValidContactEmail(contactEmail);
    setContactEmailError(contactInvalid ? CONTACT_EMAIL_INVALID_MESSAGE : null);
    const firstInvalid = FIELD_ORDER.find((field) => found[field]);
    if (firstInvalid) {
      document.getElementById(FIELD_IDS[firstInvalid])?.focus();
      return;
    }
    if (contactInvalid) {
      document.getElementById(CONTACT_EMAIL_ID)?.focus();
      return;
    }
    const patch = toSellerSettingsPatch(normalizeValues(values), initial.siret ?? null);
    update({ ...patch, vatOnDebits: canToggleDebits && patch.vatOnDebits, contactEmail: contactEmail.trim() }, {
      onSuccess: () => toast.success("Identité légale enregistrée."),
      onError: () => toast.error("Impossible d'enregistrer l'identité légale. Réessayez."),
    });
  }

  function textField(
    field: TextField,
    label: string,
    help?: string,
    options: { mono?: boolean; amber?: boolean; placeholder?: string; below?: React.ReactNode } = {},
  ) {
    const id = FIELD_IDS[field];
    const errorId = `${id}-error`;
    const helpId = `${id}-help`;
    const describedBy = [help ? helpId : null, errors[field] ? errorId : null].filter(Boolean).join(" ");
    return (
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          value={values[field]}
          onChange={(e) => setField(field, e.target.value)}
          onBlur={() => validateField(field)}
          disabled={isPending}
          placeholder={options.placeholder}
          className={cn(
            options.mono && "font-mono tabular-nums",
            options.amber && !errors[field] && "border-amber-300",
            errors[field] && "border-red-400",
          )}
          aria-invalid={errors[field] ? "true" : undefined}
          aria-describedby={describedBy || undefined}
        />
        {help && (
          <p id={helpId} className="text-xs text-slate-500">
            {help}
          </p>
        )}
        {options.below}
        <FieldError id={errorId} message={errors[field]} />
      </div>
    );
  }

  const countryOptions = EU_COUNTRIES.some((c) => c.code === values.legalCountry)
    ? EU_COUNTRIES
    : [...EU_COUNTRIES, { code: values.legalCountry, label: values.legalCountry }];

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="flex max-w-xl flex-col gap-6 rounded-lg border border-slate-200 bg-white p-6"
    >
      {textField("siret", "SIRET", SIRET_HELP, {
        mono: true,
        amber: isLegacy,
        below: (
          <>
            {derivedSiren && (
              <p className="font-mono text-xs tabular-nums text-slate-500">SIREN déduit : {derivedSiren}</p>
            )}
            {isLegacy && (
              <p role="status" className="flex items-start gap-1 text-xs text-amber-700">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{LEGACY_SIREN_WARNING}</span>
              </p>
            )}
          </>
        ),
      })}
      {textField("legalStreet", "Adresse légale : rue")}
      {textField("legalPostalCode", "Code postal")}
      {textField("legalCity", "Ville")}

      <div className="flex flex-col gap-2">
        <Label htmlFor={FIELD_IDS.legalCountry}>Pays</Label>
        <Select
          value={values.legalCountry}
          onValueChange={(value) => setField("legalCountry", value)}
          disabled={isPending}
        >
          <SelectTrigger id={FIELD_IDS.legalCountry}>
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
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={FIELD_IDS.defaultOperationCategory}>Catégorie d'opération par défaut</Label>
        <Select
          value={values.defaultOperationCategory}
          onValueChange={(value) => setField("defaultOperationCategory", value as OperationCategory)}
          disabled={isPending}
        >
          <SelectTrigger
            id={FIELD_IDS.defaultOperationCategory}
            className="h-10"
            aria-describedby={`${FIELD_IDS.defaultOperationCategory}-help`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CATEGORY_OPTIONS.map((category) => (
              <SelectItem key={category} value={category}>
                {OPERATION_CATEGORY_LABEL[category]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id={`${FIELD_IDS.defaultOperationCategory}-help`} className="text-xs text-slate-500">
          {CATEGORY_HELP}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <Switch
            id={FIELD_IDS.vatOnDebits}
            checked={canToggleDebits && values.vatOnDebits}
            onCheckedChange={(checked) => setField("vatOnDebits", checked)}
            disabled={isPending || !canToggleDebits}
            aria-disabled={!canToggleDebits}
            aria-describedby={`${FIELD_IDS.vatOnDebits}-help`}
          />
          <Label htmlFor={FIELD_IDS.vatOnDebits}>{VAT_ON_DEBITS_LABEL}</Label>
        </div>
        <p id={`${FIELD_IDS.vatOnDebits}-help`} className="text-xs text-slate-500">
          {canToggleDebits ? VAT_ON_DEBITS_HELP : VAT_ON_DEBITS_DISABLED_HELP}
        </p>
      </div>

      {textField("routingAddress", "Adresse de facturation électronique (facultatif)", ROUTING_HELP, {
        mono: true,
        placeholder: `${derivedSiren ?? "{SIREN}"}_{suffixe}`,
      })}

      <div className="flex flex-col gap-2">
        <Label htmlFor={CONTACT_EMAIL_ID}>Email de contact</Label>
        <Input
          id={CONTACT_EMAIL_ID}
          type="email"
          className={cn("h-10", contactEmailError && "border-red-400")}
          placeholder={CONTACT_EMAIL_PLACEHOLDER}
          value={contactEmail}
          onChange={(e) => {
            setContactEmail(e.target.value);
            if (contactEmailError) setContactEmailError(null);
          }}
          onBlur={() =>
            setContactEmailError(isValidContactEmail(contactEmail) ? null : CONTACT_EMAIL_INVALID_MESSAGE)
          }
          disabled={isPending}
          aria-invalid={contactEmailError ? "true" : undefined}
          aria-describedby={`${CONTACT_EMAIL_ID}-help${contactEmailError ? ` ${CONTACT_EMAIL_ID}-error` : ""}`}
        />
        <p id={`${CONTACT_EMAIL_ID}-help`} className="text-xs text-slate-500">
          {CONTACT_EMAIL_HELP}
        </p>
        {savedContactEmail.trim() === "" && (
          <p role="status" className="flex items-start gap-1 text-xs text-amber-700">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{CONTACT_EMAIL_MISSING_HINT}</span>
          </p>
        )}
        <FieldError id={`${CONTACT_EMAIL_ID}-error`} message={contactEmailError ?? undefined} />
      </div>

      <div>
        <Button type="submit" disabled={!isDirty || isPending} aria-busy={isPending}>
          {isPending ? "Enregistrement…" : "Enregistrer l'identité légale"}
        </Button>
      </div>
    </form>
  );
}

export function SettingsLegalPage() {
  const { isOwner, isLoading: isRoleLoading } = useIsOwner();
  const { data, isPending, isError, refetch } = useOrgLegalIdentity();

  function renderBody() {
    // Fail-closed : tant que le rôle n'est pas confirmé, on n'affiche ni formulaire ni carte d'accès refusé.
    if (isRoleLoading) return <SkeletonForm />;
    if (!isOwner) return <ForbiddenCard />;
    if (isPending) return <SkeletonForm />;
    if (isError) {
      return (
        <PageError
          onRetry={() => void refetch()}
          heading="Impossible de charger l'identité légale."
          retryLabel="Réessayer le chargement"
        />
      );
    }
    return (
      <>
        <LegalForm initial={data} />
        <TestEmailCard />
      </>
    );
  }

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Identité légale</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">
          Ces informations figurent sur vos factures et dans le fichier Factur-X. Elles sont obligatoires pour
          émettre une facture.
        </p>
      </header>
      {renderBody()}
    </div>
  );
}
