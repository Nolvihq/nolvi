import { useEffect, useState } from "react";
import { AlertTriangle, Scale } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Switch } from "@/shared/ui/switch";
import { ForbiddenCard, PageError, SkeletonForm } from "@/shared/ui/page-states";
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
  canToggleVatOnDebits,
  contactEmailInvalidMessage,
  contactEmailMissingHint,
  isLegacySiren,
  isValidContactEmail,
  normalizeSiren,
  sirenMismatchMessage,
  toSellerSettingsPatch,
  validateSellerLegalForm,
  type SellerLegalForm,
} from "@/entities/legal/model";

// SettingsLegalPage — page /settings/legal (Phase 6, D-12 / INVUI-04 ; phase 2 v1.3 : SIRET et réforme).
// Identité légale vendeur (SIRET + adresse + options de la réforme) : owner-only. UX fail-closed
// (useIsOwner) ; l'autorité reste le serveur (PATCH /orgs/me/settings -> 403 pour un non-owner, DTO).

const CONTACT_EMAIL_ID = "legal-contact-email";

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

interface LegalFormProps {
  initial: OrgLegalIdentity;
}

function LegalForm({ initial }: LegalFormProps) {
  const { t } = useTranslation();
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
    setContactEmailError(contactInvalid ? contactEmailInvalidMessage() : null);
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
      onSuccess: () => toast.success(t("settings-legal:page.toast_saved")),
      onError: (error) => {
        // 409 SIREN_MISMATCH : la raison est liée au champ SIRET, affichée sous le champ (et non un toast générique).
        const mismatch = sirenMismatchMessage(error);
        if (mismatch === null) {
          toast.error(t("settings-legal:page.toast_error"));
          return;
        }
        setErrors((prev) => ({ ...prev, siret: mismatch }));
        document.getElementById(LEGAL_FIELD_IDS.siret)?.focus();
      },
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
          <Label htmlFor={LEGAL_FIELD_IDS.vatOnDebits}>{t("settings-legal:page.vat_on_debits_label")}</Label>
        </div>
        <p id={`${LEGAL_FIELD_IDS.vatOnDebits}-help`} className="text-xs text-slate-500">
          {canToggleDebits
            ? t("settings-legal:page.vat_on_debits_help")
            : t("settings-legal:page.vat_on_debits_disabled_help")}
        </p>
      </div>

      <LegalTextField
        field="routingAddress"
        label={t("settings-legal:page.routing_label")}
        help={t("settings-legal:page.routing_help")}
        value={values.routingAddress}
        onChange={(value) => setField("routingAddress", value)}
        onBlur={() => validateField("routingAddress")}
        error={errors.routingAddress}
        disabled={isPending}
        mono
        placeholder={t("settings-legal:page.routing_placeholder", {
          siren: derivedSiren ?? t("settings-legal:page.routing_siren_placeholder"),
        })}
      />

      <div className="flex flex-col gap-2">
        <Label htmlFor={CONTACT_EMAIL_ID}>{t("settings-legal:page.contact_email_label")}</Label>
        <Input
          id={CONTACT_EMAIL_ID}
          type="email"
          className={cn("h-10", contactEmailError && "border-red-400")}
          placeholder={t("settings-legal:page.contact_email_placeholder")}
          value={contactEmail}
          onChange={(e) => {
            setContactEmail(e.target.value);
            if (contactEmailError) setContactEmailError(null);
          }}
          onBlur={() =>
            setContactEmailError(isValidContactEmail(contactEmail) ? null : contactEmailInvalidMessage())
          }
          disabled={isPending}
          aria-invalid={contactEmailError ? "true" : undefined}
          aria-describedby={`${CONTACT_EMAIL_ID}-help${contactEmailError ? ` ${CONTACT_EMAIL_ID}-error` : ""}`}
        />
        <p id={`${CONTACT_EMAIL_ID}-help`} className="text-xs text-slate-500">
          {t("settings-legal:page.contact_email_help")}
        </p>
        {savedContactEmail.trim() === "" && (
          <p role="status" className="flex items-start gap-1 text-xs text-amber-700">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{contactEmailMissingHint()}</span>
          </p>
        )}
        <FieldError id={`${CONTACT_EMAIL_ID}-error`} message={contactEmailError ?? undefined} />
      </div>

      <div>
        <Button type="submit" disabled={!isDirty || isPending} aria-busy={isPending}>
          {isPending ? t("settings-legal:page.saving") : t("settings-legal:page.save")}
        </Button>
      </div>
    </form>
  );
}

export function SettingsLegalPage() {
  const { t } = useTranslation();
  const { isOwner, isLoading: isRoleLoading } = useIsOwner();
  const { data, isPending, isError, refetch } = useOrgLegalIdentity();

  function renderBody() {
    // Fail-closed : tant que le rôle n'est pas confirmé, on n'affiche ni formulaire ni carte d'accès refusé.
    if (isRoleLoading) return <SkeletonForm />;
    if (!isOwner) return <ForbiddenCard icon={Scale} />;
    if (isPending) return <SkeletonForm />;
    if (isError) {
      return (
        <PageError
          onRetry={() => void refetch()}
          heading={t("settings-legal:page.load_error_heading")}
          retryLabel={t("settings-legal:page.retry_load")}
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
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("settings-legal:page.title")}</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">
          {t("settings-legal:page.intro")}
        </p>
      </header>
      {renderBody()}
    </div>
  );
}
