import { useEffect, useState } from "react";
import { AlertTriangle, Scale } from "lucide-react";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { PageError } from "@/shared/ui/page-states";
import { cn } from "@/shared/lib/utils";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { TestEmailCard } from "@/features/test-email/ui/test-email-card";
import {
  DEFAULT_CATEGORY,
  DEFAULT_COUNTRY,
  FieldError,
  LEGAL_FIELD_IDS,
  LegalAddressFields,
  LegalTextField,
  OperationCategoryField,
  SiretField,
  getDerivedSiren,
  type LegalFormErrors,
} from "@/features/legal-identity-form/ui/legal-identity-fields";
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
  type SellerLegalForm,
} from "@/entities/legal/model";

// SettingsLegalPage — page /settings/legal (Phase 6, D-12 / INVUI-04 ; phase 2 v1.3 : SIRET et réforme).
// Identité légale vendeur (SIRET + adresse + options de la réforme) : owner-only. UX fail-closed
// (useIsOwner) ; l'autorité reste le serveur (PATCH /orgs/me/settings -> 403 pour un non-owner, DTO).

const VAT_ON_DEBITS_LABEL = "Option pour le paiement de la TVA d'après les débits";
const VAT_ON_DEBITS_HELP =
  "La mention figure sur les factures de prestation de services et de biens et services. Elle est figée à l'émission : un changement ne touche pas les factures déjà émises.";
const VAT_ON_DEBITS_DISABLED_HELP = "Indisponible en franchise en base de TVA.";
const ROUTING_HELP =
  "Laissez vide : votre SIREN est utilisé. Renseignez une adresse spécifique déclarée dans l'annuaire, par exemple SIREN_SIRET.";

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

interface LegalFormProps {
  initial: OrgLegalIdentity;
}

function LegalForm({ initial }: LegalFormProps) {
  const { mutate: update, isPending } = useUpdateOrgLegalIdentity();
  const baseline = normalizeValues(toFormValues(initial));

  const [values, setValues] = useState<SellerLegalForm>(() => toFormValues(initial));
  const [errors, setErrors] = useState<LegalFormErrors>({});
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
  const derivedSiren = getDerivedSiren(values.siret);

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
      document.getElementById(LEGAL_FIELD_IDS[firstInvalid])?.focus();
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

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="flex max-w-xl flex-col gap-6 rounded-lg border border-slate-200 bg-white p-6"
    >
      <SiretField
        value={values.siret}
        onChange={(value) => setField("siret", value)}
        onBlur={() => validateField("siret")}
        error={errors.siret}
        legacyWarning={isLegacy}
        disabled={isPending}
      />
      <LegalAddressFields
        values={values}
        onChange={setField}
        onBlur={validateField}
        errors={errors}
        disabled={isPending}
      />
      <OperationCategoryField
        value={values.defaultOperationCategory}
        onChange={(value) => setField("defaultOperationCategory", value)}
        disabled={isPending}
      />

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <Switch
            id={LEGAL_FIELD_IDS.vatOnDebits}
            checked={canToggleDebits && values.vatOnDebits}
            onCheckedChange={(checked) => setField("vatOnDebits", checked)}
            disabled={isPending || !canToggleDebits}
            aria-disabled={!canToggleDebits}
            aria-describedby={`${LEGAL_FIELD_IDS.vatOnDebits}-help`}
          />
          <Label htmlFor={LEGAL_FIELD_IDS.vatOnDebits}>{VAT_ON_DEBITS_LABEL}</Label>
        </div>
        <p id={`${LEGAL_FIELD_IDS.vatOnDebits}-help`} className="text-xs text-slate-500">
          {canToggleDebits ? VAT_ON_DEBITS_HELP : VAT_ON_DEBITS_DISABLED_HELP}
        </p>
      </div>

      <LegalTextField
        field="routingAddress"
        label="Adresse de facturation électronique (facultatif)"
        help={ROUTING_HELP}
        value={values.routingAddress}
        onChange={(value) => setField("routingAddress", value)}
        onBlur={() => validateField("routingAddress")}
        error={errors.routingAddress}
        disabled={isPending}
        mono
        placeholder={`${derivedSiren ?? "{SIREN}"}_{suffixe}`}
      />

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
