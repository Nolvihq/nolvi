import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { cn } from "@/shared/lib/utils";
import { EU_COUNTRIES } from "@/shared/lib/countries";
import { normalizeSiren, validateSellerSiret, type SellerLegalForm } from "@/entities/legal/model";
import { OPERATION_CATEGORY_LABEL, deriveSiren, type OperationCategory } from "@kessel/shared";

// Champs d'identité légale partagés entre /settings/legal et l'assistant d'onboarding (UI-SPEC U-06).
// Composants contrôlés : valeur et erreurs viennent du parent, aucune requête ici. La validation
// (validateSellerLegalForm) et l'enregistrement restent chez le parent.

export const DEFAULT_COUNTRY = "FR";
export const DEFAULT_CATEGORY: OperationCategory = "SERVICES";
const CATEGORY_OPTIONS = Object.keys(OPERATION_CATEGORY_LABEL) as OperationCategory[];

const SIRET_HELP = "14 chiffres. Les espaces sont ignorés. Le SIREN en est déduit automatiquement.";
const LEGACY_SIREN_WARNING =
  "Votre SIREN est enregistré sur 9 chiffres. Saisissez le SIRET complet (14 chiffres) pour pouvoir émettre.";
const CATEGORY_HELP = "Appliquée aux nouveaux brouillons. Modifiable facture par facture jusqu'à l'émission.";

export const LEGAL_FIELD_IDS: Record<keyof SellerLegalForm, string> = {
  siret: "legal-siret",
  legalStreet: "legal-street",
  legalPostalCode: "legal-postal-code",
  legalCity: "legal-city",
  legalCountry: "legal-country",
  defaultOperationCategory: "legal-default-category",
  vatOnDebits: "legal-vat-on-debits",
  routingAddress: "legal-routing-address",
};

export type LegalFormErrors = Partial<Record<keyof SellerLegalForm, string>>;

type TextFieldName = "siret" | "legalStreet" | "legalPostalCode" | "legalCity" | "routingAddress";

/** SIREN déduit d'un SIRET valide, sinon null. */
export function getDerivedSiren(siret: string): string | null {
  return validateSellerSiret(siret) === null ? deriveSiren(normalizeSiren(siret)) : null;
}

interface FieldErrorProps {
  id: string;
  message?: string;
}

export function FieldError({ id, message }: FieldErrorProps) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs text-red-600">
      {message}
    </p>
  );
}

interface LegalTextFieldProps {
  field: TextFieldName;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string;
  help?: string;
  disabled?: boolean;
  mono?: boolean;
  amber?: boolean;
  placeholder?: string;
  below?: ReactNode;
}

export function LegalTextField({
  field,
  label,
  value,
  onChange,
  onBlur,
  error,
  help,
  disabled,
  mono,
  amber,
  placeholder,
  below,
}: LegalTextFieldProps) {
  const id = LEGAL_FIELD_IDS[field];
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  const describedBy = [help ? helpId : null, error ? errorId : null].filter(Boolean).join(" ");
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        disabled={disabled}
        placeholder={placeholder}
        className={cn(mono && "font-mono tabular-nums", amber && !error && "border-amber-300", error && "border-red-400")}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={describedBy || undefined}
      />
      {help && (
        <p id={helpId} className="text-xs text-slate-500">
          {help}
        </p>
      )}
      {below}
      <FieldError id={errorId} message={error} />
    </div>
  );
}

interface SiretFieldProps {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string;
  legacyWarning: boolean;
  disabled?: boolean;
}

export function SiretField({ value, onChange, onBlur, error, legacyWarning, disabled }: SiretFieldProps) {
  const derivedSiren = getDerivedSiren(value);
  return (
    <LegalTextField
      field="siret"
      label="SIRET"
      help={SIRET_HELP}
      value={value}
      onChange={onChange}
      onBlur={onBlur}
      error={error}
      disabled={disabled}
      mono
      amber={legacyWarning}
      below={
        <>
          {derivedSiren && (
            <p className="font-mono text-xs tabular-nums text-slate-500">SIREN déduit : {derivedSiren}</p>
          )}
          {legacyWarning && (
            <p role="status" className="flex items-start gap-1 text-xs text-amber-700">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{LEGACY_SIREN_WARNING}</span>
            </p>
          )}
        </>
      }
    />
  );
}

export interface LegalAddressValues {
  legalStreet: string;
  legalPostalCode: string;
  legalCity: string;
  legalCountry: string;
}

type AddressField = keyof LegalAddressValues;

interface LegalAddressFieldsProps {
  values: LegalAddressValues;
  onChange: (field: AddressField, value: string) => void;
  onBlur?: (field: AddressField) => void;
  errors: LegalFormErrors;
  disabled?: boolean;
}

export function LegalAddressFields({ values, onChange, onBlur, errors, disabled }: LegalAddressFieldsProps) {
  const countryOptions = EU_COUNTRIES.some((c) => c.code === values.legalCountry)
    ? EU_COUNTRIES
    : [...EU_COUNTRIES, { code: values.legalCountry, label: values.legalCountry }];

  return (
    <>
      <LegalTextField
        field="legalStreet"
        label="Adresse légale : rue"
        value={values.legalStreet}
        onChange={(v) => onChange("legalStreet", v)}
        onBlur={() => onBlur?.("legalStreet")}
        error={errors.legalStreet}
        disabled={disabled}
      />
      <LegalTextField
        field="legalPostalCode"
        label="Code postal"
        value={values.legalPostalCode}
        onChange={(v) => onChange("legalPostalCode", v)}
        onBlur={() => onBlur?.("legalPostalCode")}
        error={errors.legalPostalCode}
        disabled={disabled}
      />
      <LegalTextField
        field="legalCity"
        label="Ville"
        value={values.legalCity}
        onChange={(v) => onChange("legalCity", v)}
        onBlur={() => onBlur?.("legalCity")}
        error={errors.legalCity}
        disabled={disabled}
      />

      <div className="flex flex-col gap-2">
        <Label htmlFor={LEGAL_FIELD_IDS.legalCountry}>Pays</Label>
        <Select
          value={values.legalCountry}
          onValueChange={(value) => onChange("legalCountry", value)}
          disabled={disabled}
        >
          <SelectTrigger id={LEGAL_FIELD_IDS.legalCountry}>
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
      </div>
    </>
  );
}

interface OperationCategoryFieldProps {
  value: OperationCategory;
  onChange: (value: OperationCategory) => void;
  disabled?: boolean;
}

export function OperationCategoryField({ value, onChange, disabled }: OperationCategoryFieldProps) {
  const id = LEGAL_FIELD_IDS.defaultOperationCategory;
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>Catégorie d'opération par défaut</Label>
      <Select value={value} onValueChange={(v) => onChange(v as OperationCategory)} disabled={disabled}>
        <SelectTrigger id={id} className="h-10" aria-describedby={`${id}-help`}>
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
      <p id={`${id}-help`} className="text-xs text-slate-500">
        {CATEGORY_HELP}
      </p>
    </div>
  );
}
