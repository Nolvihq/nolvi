import { z } from "zod";
import { isValidSirenSiret } from "@kessel/shared";

// Validation de l'identité légale côté web (UX uniquement, T-6-14) : le DTO serveur re-valide
// (Transform de nettoyage + IsSirenSiret). Messages exacts de l'UI-SPEC phase 6.

export const REQUIRED_MESSAGE = "Champ requis.";

const SELLER_LENGTH_MESSAGE = "SIREN invalide : 9 chiffres attendus.";
const SELLER_CHECK_MESSAGE = "SIREN invalide : le numéro de contrôle est incorrect.";
const CLIENT_LENGTH_MESSAGE = "Saisissez 9 chiffres (SIREN) ou 14 chiffres (SIRET).";
const CLIENT_CHECK_MESSAGE = "Numéro invalide : le numéro de contrôle est incorrect.";
const CLIENT_FR_SIREN_REQUIRED = "SIREN/SIRET requis pour un client français.";
const COUNTRY_MESSAGE = "Code pays à 2 lettres (ex. FR).";
const NAME_REQUIRED = "Nom requis.";
const NAME_MAX = 100;
const SIREN_LENGTH = 9;
const SIRET_LENGTH = 14;
const DEFAULT_COUNTRY = "FR";
const COUNTRY_PATTERN = /^[A-Za-z]{2}$/;

/** Même regex que les DTO serveur : retire espaces, points et tirets. */
export function normalizeSiren(v: string): string {
  return v.replace(/[\s.-]/g, "");
}

/** SIREN vendeur : exactement 9 chiffres + Luhn. */
export function validateSellerSiren(raw: string): string | null {
  const siren = normalizeSiren(raw);
  if (!new RegExp(`^\\d{${SIREN_LENGTH}}$`).test(siren)) return SELLER_LENGTH_MESSAGE;
  return isValidSirenSiret(siren) ? null : SELLER_CHECK_MESSAGE;
}

/** SIREN/SIRET acheteur : facultatif (B-09) ; sinon 9 ou 14 chiffres + Luhn. */
export function validateClientSiren(raw: string): string | null {
  const siren = normalizeSiren(raw);
  if (siren === "") return null;
  if (!/^\d+$/.test(siren) || (siren.length !== SIREN_LENGTH && siren.length !== SIRET_LENGTH)) {
    return CLIENT_LENGTH_MESSAGE;
  }
  return isValidSirenSiret(siren) ? null : CLIENT_CHECK_MESSAGE;
}

// Email de contact d'agence (D-03/D-08) : vide = effacement. Le DTO serveur (IsEmail) reste l'autorité.
export const CONTACT_EMAIL_INVALID_MESSAGE = "Saisissez une adresse email valide.";
export const CONTACT_EMAIL_MISSING_HINT =
  "Renseignez un email de contact : il apparaît sur la page de lien expiré et sert d'adresse de réponse aux emails.";
const CONTACT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidContactEmail(raw: string): boolean {
  const value = raw.trim();
  return value === "" || CONTACT_EMAIL_PATTERN.test(value);
}

export interface SellerLegalForm {
  siren: string;
  legalStreet: string;
  legalPostalCode: string;
  legalCity: string;
  legalCountry: string;
}

export function validateSellerLegalForm(values: SellerLegalForm): Partial<Record<keyof SellerLegalForm, string>> {
  const errors: Partial<Record<keyof SellerLegalForm, string>> = {};
  const sirenError = validateSellerSiren(values.siren);
  if (sirenError) errors.siren = sirenError;
  for (const field of ["legalStreet", "legalPostalCode", "legalCity"] as const) {
    if (values[field].trim() === "") errors[field] = REQUIRED_MESSAGE;
  }
  const country = values.legalCountry.trim();
  if (country === "") errors.legalCountry = REQUIRED_MESSAGE;
  else if (!COUNTRY_PATTERN.test(country)) errors.legalCountry = COUNTRY_MESSAGE;
  return errors;
}

export const clientOrgEditSchema = z
  .object({
    name: z.string().trim().min(1, NAME_REQUIRED).max(NAME_MAX),
    siren: z.string().optional(),
    country: z.string().trim().regex(COUNTRY_PATTERN, COUNTRY_MESSAGE),
    street: z.string().trim().optional(),
    postalCode: z.string().trim().optional(),
    city: z.string().trim().optional(),
  })
  .superRefine((values, ctx) => {
    const message = validateClientSiren(values.siren ?? "");
    if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["siren"], message });
  });

export type ClientOrgEditValues = z.infer<typeof clientOrgEditSchema>;

export interface IssuableClientValues {
  country: string;
  siren: string;
  street: string;
  postalCode: string;
  city: string;
}

/** Mode « ouvert depuis la checklist » (B-09) : champs requis pour pouvoir émettre. */
export function issuableClientErrors(
  values: IssuableClientValues,
): Partial<Record<"siren" | "street" | "postalCode" | "city", string>> {
  const errors: Partial<Record<"siren" | "street" | "postalCode" | "city", string>> = {};
  for (const field of ["street", "postalCode", "city"] as const) {
    if (values[field].trim() === "") errors[field] = REQUIRED_MESSAGE;
  }
  const country = values.country.trim() === "" ? DEFAULT_COUNTRY : values.country.trim().toUpperCase();
  if (normalizeSiren(values.siren) === "") {
    if (country === DEFAULT_COUNTRY) errors.siren = CLIENT_FR_SIREN_REQUIRED;
  } else {
    const message = validateClientSiren(values.siren);
    if (message) errors.siren = message;
  }
  return errors;
}

export interface ClientOrgPatch {
  name: string;
  siren?: string;
  country: string;
  street: string | null;
  postalCode: string | null;
  city: string | null;
}

const emptyToNull = (v: string | undefined): string | null => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

/** Corps PATCH : SIREN normalisé et omis si vide (le serveur rejette ""), adresses vides -> null. */
export function toClientOrgPatch(values: ClientOrgEditValues): ClientOrgPatch {
  const siren = normalizeSiren(values.siren ?? "");
  return {
    name: values.name.trim(),
    ...(siren === "" ? {} : { siren }),
    country: values.country.trim().toUpperCase(),
    street: emptyToNull(values.street),
    postalCode: emptyToNull(values.postalCode),
    city: emptyToNull(values.city),
  };
}
