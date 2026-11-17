import { z } from "zod";
import { isFrenchLegalCountry, isValidRoutingAddress, isValidSirenSiret, type OperationCategory } from "@kessel/shared";

// Validation de l'identité légale côté web (UX uniquement, T-6-14) : le DTO serveur re-valide
// (Transform de nettoyage + IsSirenSiret). Messages exacts de l'UI-SPEC phase 6.

export const REQUIRED_MESSAGE = "Champ requis.";

const SELLER_SIRET_MESSAGE = "Saisissez un SIRET valide de 14 chiffres.";
const ROUTING_SELLER_MESSAGE =
  "Adresse invalide : elle doit commencer par votre SIREN, puis des suffixes séparés par « _ » (lettres, chiffres, « . », « - »).";
const ROUTING_CLIENT_MESSAGE =
  "Adresse invalide : elle doit commencer par le SIREN du client, puis des suffixes séparés par « _ ».";
const PUBLIC_SIRET_REQUIRED_MESSAGE = "Un SIRET de 14 chiffres est requis pour une entité publique.";
const CLIENT_LENGTH_MESSAGE = "Saisissez 9 chiffres (SIREN) ou 14 chiffres (SIRET).";
const CLIENT_CHECK_MESSAGE = "Numéro invalide : le numéro de contrôle est incorrect.";
const CLIENT_FR_SIREN_REQUIRED = "SIREN/SIRET requis pour un client français.";
const COUNTRY_MESSAGE = "Code pays à 2 lettres (ex. FR).";
const NAME_REQUIRED = "Nom requis.";
const NAME_MAX = 100;
const SIREN_LENGTH = 9;
const SIRET_LENGTH = 14;
const COUNTRY_PATTERN = /^[A-Za-z]{2}$/;

/** Même regex que les DTO serveur : retire espaces, points et tirets. */
export function normalizeSiren(v: string): string {
  return v.replace(/[\s.-]/g, "");
}

/** SIRET vendeur : exactement 14 chiffres + Luhn (le SIREN en est déduit). */
export function validateSellerSiret(raw: string): string | null {
  const siret = normalizeSiren(raw);
  if (!/^\d{14}$/.test(siret)) return SELLER_SIRET_MESSAGE;
  return isValidSirenSiret(siret) ? null : SELLER_SIRET_MESSAGE;
}

/** Valeur v1.2 héritée : SIREN à 9 chiffres à compléter en SIRET. */
export function isLegacySiren(raw: string): boolean {
  return /^\d{9}$/.test(normalizeSiren(raw));
}

/** L'option TVA sur les débits n'existe qu'en régime NORMAL ; régime inconnu = désactivée (fail-closed). */
export function canToggleVatOnDebits(vatRegime: string | null | undefined): boolean {
  return vatRegime === "NORMAL";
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
  siret: string;
  legalStreet: string;
  legalPostalCode: string;
  legalCity: string;
  legalCountry: string;
  defaultOperationCategory: OperationCategory;
  vatOnDebits: boolean;
  routingAddress: string;
}

/** Le SIRET n'est contrôlé que s'il est modifié : une valeur héritée (9 chiffres) ne bloque pas les réglages sans rapport. */
export function isSiretUnchanged(siret: string, savedSiret: string | null | undefined): boolean {
  return savedSiret !== undefined && normalizeSiren(siret) === normalizeSiren(savedSiret ?? "");
}

export function validateSellerLegalForm(
  values: SellerLegalForm,
  savedSiret?: string | null,
): Partial<Record<keyof SellerLegalForm, string>> {
  const errors: Partial<Record<keyof SellerLegalForm, string>> = {};
  const siretError = isSiretUnchanged(values.siret, savedSiret) ? null : validateSellerSiret(values.siret);
  if (siretError) errors.siret = siretError;
  for (const field of ["legalStreet", "legalPostalCode", "legalCity"] as const) {
    if (values[field].trim() === "") errors[field] = REQUIRED_MESSAGE;
  }
  const country = values.legalCountry.trim();
  if (country === "") errors.legalCountry = REQUIRED_MESSAGE;
  else if (!COUNTRY_PATTERN.test(country)) errors.legalCountry = COUNTRY_MESSAGE;
  const routing = values.routingAddress.trim();
  if (routing !== "" && !isValidRoutingAddress(routing, normalizeSiren(values.siret))) {
    errors.routingAddress = ROUTING_SELLER_MESSAGE;
  }
  return errors;
}

/** Corps PATCH des réglages légaux : valeurs normalisées, SIRET omis s'il est inchangé (le serveur exige 14 chiffres). */
export function toSellerSettingsPatch(
  values: SellerLegalForm,
  savedSiret: string | null | undefined,
): Omit<SellerLegalForm, "siret"> & { siret?: string } {
  const { siret, ...rest } = values;
  const normalized = {
    ...rest,
    legalStreet: values.legalStreet.trim(),
    legalPostalCode: values.legalPostalCode.trim(),
    legalCity: values.legalCity.trim(),
    legalCountry: values.legalCountry.trim().toUpperCase(),
    routingAddress: values.routingAddress.trim(),
  };
  return isSiretUnchanged(siret, savedSiret) ? normalized : { ...normalized, siret: normalizeSiren(siret) };
}

export const clientOrgEditSchema = z
  .object({
    name: z.string().trim().min(1, NAME_REQUIRED).max(NAME_MAX),
    siren: z.string().optional(),
    country: z.string().trim().regex(COUNTRY_PATTERN, COUNTRY_MESSAGE),
    street: z.string().trim().optional(),
    postalCode: z.string().trim().optional(),
    city: z.string().trim().optional(),
    isPublicEntity: z.boolean(),
    routingAddress: z.string(),
  })
  .superRefine((values, ctx) => {
    const message = validateClientSiren(values.siren ?? "");
    if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["siren"], message });
    const routing = values.routingAddress.trim();
    if (routing !== "" && !isValidRoutingAddress(routing, normalizeSiren(values.siren ?? ""))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["routingAddress"], message: ROUTING_CLIENT_MESSAGE });
    }
  });

export type ClientOrgEditValues = z.infer<typeof clientOrgEditSchema>;

export interface IssuableClientValues {
  country: string;
  siren: string;
  street: string;
  postalCode: string;
  city: string;
  isPublicEntity: boolean;
}

/** Mode « ouvert depuis la checklist » (B-09) : champs requis pour pouvoir émettre. */
export function issuableClientErrors(
  values: IssuableClientValues,
  strict = true,
): Partial<Record<"siren" | "street" | "postalCode" | "city", string>> {
  const errors: Partial<Record<"siren" | "street" | "postalCode" | "city", string>> = {};
  for (const field of ["street", "postalCode", "city"] as const) {
    if (values[field].trim() === "") errors[field] = REQUIRED_MESSAGE;
  }
  const isFrench = isFrenchLegalCountry(values.country);
  if (strict && isFrench && values.isPublicEntity && normalizeSiren(values.siren).length !== SIRET_LENGTH) {
    errors.siren = PUBLIC_SIRET_REQUIRED_MESSAGE;
  } else if (normalizeSiren(values.siren) === "") {
    if (isFrench) errors.siren = CLIENT_FR_SIREN_REQUIRED;
  } else {
    const message = validateClientSiren(values.siren);
    if (message) errors.siren = message;
  }
  return errors;
}

export interface ClientOrgPatch {
  name: string;
  siren?: string;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  // Champs owner-only : omis du corps par un non-owner (le serveur répond 403 sinon).
  country?: string;
  isPublicEntity?: boolean;
  routingAddress?: string | null;
}

const emptyToNull = (v: string | undefined): string | null => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

/** Corps PATCH d'un non-owner : seuls nom et adresse (siren, pays, entité publique, routage sont owner-only, 403 sinon). */
export function toNonOwnerClientOrgPatch(
  patch: ClientOrgPatch,
): Pick<ClientOrgPatch, "name" | "street" | "postalCode" | "city"> {
  return { name: patch.name, street: patch.street, postalCode: patch.postalCode, city: patch.city };
}

/** Corps PATCH : SIREN normalisé et omis si vide (le serveur rejette ""), adresses vides -> null, champs de réforme neutralisés hors France (D-11). */
export function toClientOrgPatch(values: ClientOrgEditValues): ClientOrgPatch {
  const siren = normalizeSiren(values.siren ?? "");
  const country = values.country.trim().toUpperCase();
  const isFrench = isFrenchLegalCountry(country);
  return {
    name: values.name.trim(),
    ...(siren === "" ? {} : { siren }),
    country,
    street: emptyToNull(values.street),
    postalCode: emptyToNull(values.postalCode),
    city: emptyToNull(values.city),
    isPublicEntity: isFrench && values.isPublicEntity,
    routingAddress: isFrench ? emptyToNull(values.routingAddress) : null,
  };
}
