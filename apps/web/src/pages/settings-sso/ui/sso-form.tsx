import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode, RefObject } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";
import type { CreateSsoProviderInput, SsoJitRole } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Switch } from "@/shared/ui/switch";
import { cn } from "@/shared/lib/utils";
import {
  EMPTY_SSO_FORM_VALUES,
  firstInvalidSsoField,
  jitRoleOptions,
  redirectUriPreview,
  ssoErrorField,
  ssoErrorMessageKey,
  toCreateSsoInput,
  validateSsoField,
  validateSsoForm,
  type SsoField,
  type SsoFieldErrorKind,
  type SsoFormErrors,
  type SsoFormValues,
} from "@/entities/sso/model";
import { RedirectUriField } from "./sso-detail-card";

// SsoForm : formulaire du fournisseur SSO (UI-SPEC « Create form »). Ici seul le mode `create` ; l'édition
// ajoute son mode au même composant. Le secret est en écriture seule : jamais prérempli, jamais relu, effacé au
// démontage (la carte de lecture remplace le formulaire après la création).

const NOTICE_CLASS = "flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600";
const SUBMIT_ERROR_CLASS = "rounded-md bg-red-50 px-4 py-2 text-xs text-red-600";
const INVALID_FIELD_CLASS = "border-red-400";
const SUBMIT_ERROR_ID = "sso-error";
const FIELD_IDS: Record<SsoField, string> = {
  providerId: "sso-provider-id",
  issuer: "sso-issuer",
  clientId: "sso-client-id",
  clientSecret: "sso-client-secret",
  domains: "sso-domains",
};
const JIT_SWITCH_ID = "sso-jit";
const JIT_ROLE_ID = "sso-jit-role";

export interface SsoFormProps {
  mode: "create";
  /** Origine du web (window.location.origin) : sert à l'aperçu de l'adresse de redirection. */
  origin: string;
  isPending: boolean;
  /** Dernière erreur d'envoi (ApiError ou autre) ; null sans échec. Jamais affichée telle quelle. */
  submitError: unknown;
  onSubmit: (input: CreateSsoProviderInput) => void;
  onCancel: () => void;
  initialValues?: Partial<SsoFormValues>;
}

interface FieldProps {
  field: SsoField;
  label: string;
  help?: string;
  error: string | null;
  isInvalid: boolean;
  children: (aria: { id: string; "aria-describedby": string | undefined; "aria-invalid": true | undefined; className: string | undefined }) => ReactNode;
}

function Field({ field, label, help, error, isInvalid, children }: FieldProps) {
  const id = FIELD_IDS[field];
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = [help ? helpId : null, error ? errorId : null].filter(Boolean).join(" ");
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        "aria-describedby": describedBy || undefined,
        "aria-invalid": isInvalid ? true : undefined,
        className: isInvalid ? INVALID_FIELD_CLASS : undefined,
      })}
      {help && (
        <p id={helpId} className="text-xs text-slate-500">
          {help}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

export function SsoForm({ origin, isPending, submitError, onSubmit, onCancel, initialValues }: SsoFormProps) {
  const { t } = useTranslation();
  const [values, setValues] = useState<SsoFormValues>({ ...EMPTY_SSO_FORM_VALUES, ...initialValues });
  const [errors, setErrors] = useState<SsoFormErrors>({});
  const refs: Record<SsoField, RefObject<HTMLInputElement | null>> = {
    providerId: useRef<HTMLInputElement>(null),
    issuer: useRef<HTMLInputElement>(null),
    clientId: useRef<HTMLInputElement>(null),
    clientSecret: useRef<HTMLInputElement>(null),
    domains: useRef<HTMLInputElement>(null),
  };

  // Le serveur désigne parfois le champ fautif : on le focalise à chaque nouvel échec.
  const serverField = ssoErrorField(submitError);
  useEffect(() => {
    if (submitError && serverField) refs[serverField].current?.focus();
    // Les refs sont stables : seule une nouvelle erreur déclenche le focus.
  }, [submitError]);

  function setValue<K extends keyof SsoFormValues>(key: K, value: SsoFormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
    if (key in errors) setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function fieldErrorText(field: SsoField, kind: SsoFieldErrorKind | undefined): string | null {
    if (kind === undefined) return null;
    if (kind === "required") return t("settings-sso:fields.required");
    switch (field) {
      case "providerId":
        return t("settings-sso:fields.provider_id.error_format");
      case "issuer":
        return t("settings-sso:fields.issuer.error_format");
      case "domains":
        return t("settings-sso:fields.domains.error_format");
      default:
        // clientId et clientSecret n'ont que la règle « obligatoire ».
        return t("settings-sso:fields.required");
    }
  }

  const errorFor = (field: SsoField): string | null => fieldErrorText(field, errors[field]);
  // Une erreur du serveur sur l'identifiant ou l'émetteur marque le champ invalide sans texte propre :
  // son message figure dans le bloc d'alerte.
  const isInvalid = (field: SsoField): boolean => errors[field] !== undefined || (Boolean(submitError) && serverField === field);

  function handleBlur(field: SsoField) {
    if (field !== "providerId" || values.providerId === "") return;
    const kind = validateSsoField(field, values);
    setErrors((current) => ({ ...current, providerId: kind ?? undefined }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;
    const found = validateSsoForm(values);
    const first = firstInvalidSsoField(found);
    if (first !== null) {
      setErrors(found);
      refs[first].current?.focus();
      return;
    }
    const input = toCreateSsoInput(values);
    if (input !== null) onSubmit(input);
  }

  const preview = redirectUriPreview(origin, values.providerId);

  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">{t("settings-sso:form.title_create")}</h2>
      <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
        <p role="note" className={NOTICE_CLASS}>
          <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            <Trans i18nKey="settings-sso:form.trusted_origin_notice" components={{ code: <code className="font-mono" /> }} />
          </span>
        </p>

        <Field
          field="providerId"
          label={t("settings-sso:fields.provider_id.label")}
          help={t("settings-sso:fields.provider_id.help")}
          error={errorFor("providerId")}
          isInvalid={isInvalid("providerId")}
        >
          {(aria) => (
            <Input
              {...aria}
              ref={refs.providerId}
              className={cn("font-mono", aria.className)}
              value={values.providerId}
              placeholder={t("settings-sso:fields.provider_id.placeholder")}
              maxLength={32}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setValue("providerId", event.target.value)}
              onBlur={() => handleBlur("providerId")}
            />
          )}
        </Field>

        <RedirectUriField value={preview} />

        <Field
          field="issuer"
          label={t("settings-sso:fields.issuer.label")}
          help={t("settings-sso:fields.issuer.help")}
          error={errorFor("issuer")}
          isInvalid={isInvalid("issuer")}
        >
          {(aria) => (
            <Input
              {...aria}
              ref={refs.issuer}
              type="url"
              inputMode="url"
              value={values.issuer}
              placeholder={t("settings-sso:fields.issuer.placeholder")}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setValue("issuer", event.target.value)}
            />
          )}
        </Field>

        <Field
          field="clientId"
          label={t("settings-sso:fields.client_id.label")}
          error={errorFor("clientId")}
          isInvalid={isInvalid("clientId")}
        >
          {(aria) => (
            <Input
              {...aria}
              ref={refs.clientId}
              value={values.clientId}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setValue("clientId", event.target.value)}
            />
          )}
        </Field>

        <Field
          field="clientSecret"
          label={t("settings-sso:fields.client_secret.label")}
          help={t("settings-sso:fields.client_secret.help_create")}
          error={errorFor("clientSecret")}
          isInvalid={isInvalid("clientSecret")}
        >
          {(aria) => (
            <Input
              {...aria}
              ref={refs.clientSecret}
              type="password"
              value={values.clientSecret}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) => setValue("clientSecret", event.target.value)}
            />
          )}
        </Field>

        <Field
          field="domains"
          label={t("settings-sso:fields.domains.label")}
          help={t("settings-sso:fields.domains.help")}
          error={errorFor("domains")}
          isInvalid={isInvalid("domains")}
        >
          {(aria) => (
            <Input
              {...aria}
              ref={refs.domains}
              value={values.domains}
              placeholder={t("settings-sso:fields.domains.placeholder")}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setValue("domains", event.target.value)}
            />
          )}
        </Field>

        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Switch
              id={JIT_SWITCH_ID}
              checked={values.jitEnabled}
              onCheckedChange={(checked) => setValue("jitEnabled", checked)}
              aria-describedby={`${JIT_SWITCH_ID}-help`}
            />
            <Label htmlFor={JIT_SWITCH_ID}>{t("settings-sso:fields.jit.label")}</Label>
          </div>
          <p id={`${JIT_SWITCH_ID}-help`} className="text-xs text-slate-500">
            {t("settings-sso:fields.jit.help")}
          </p>
          {values.jitEnabled && (
            <>
              <p role="status" className="flex items-start gap-2 text-xs text-amber-700">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("settings-sso:fields.jit.notice")}</span>
              </p>
              <div className="flex flex-col gap-1">
                <Label htmlFor={JIT_ROLE_ID}>{t("settings-sso:fields.jit_role.label")}</Label>
                <Select value={values.jitRole} onValueChange={(role) => setValue("jitRole", role as SsoJitRole)}>
                  <SelectTrigger id={JIT_ROLE_ID} aria-describedby={`${JIT_ROLE_ID}-help`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {jitRoleOptions().map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p id={`${JIT_ROLE_ID}-help`} className="text-xs text-slate-500">
                  {t("settings-sso:fields.jit_role.help")}
                </p>
              </div>
            </>
          )}
        </div>

        {submitError ? (
          <p role="alert" id={SUBMIT_ERROR_ID} className={SUBMIT_ERROR_CLASS}>
            {t(ssoErrorMessageKey(submitError))}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="font-semibold" disabled={isPending} aria-describedby={submitError ? SUBMIT_ERROR_ID : undefined}>
            {isPending ? t("settings-sso:actions.saving") : t("settings-sso:actions.create")}
          </Button>
          <Button type="button" variant="outline" className="font-semibold" onClick={onCancel}>
            {t("settings-sso:actions.cancel_create")}
          </Button>
        </div>
      </form>
    </section>
  );
}
