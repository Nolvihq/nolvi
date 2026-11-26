import { z } from "zod";
import { i18n } from "@/shared/i18n";
import {
  EINVOICE_ERROR_CODE,
  isFrenchLegalCountry,
  isValidRoutingAddress,
  isValidSirenSiret,
  type OperationCategory,
} from "@kessel/shared";

// Validation de l'identité légale côté web (UX uniquement, T-6-14) : le DTO serveur re-valide
// (Transform de nettoyage + IsSirenSiret). Messages exacts de l'UI-SPEC phase 6.

// Messages résolus à l'appel (langue active au moment de la validation), jamais figés à l'import.
export function requiredMessage(): string {
  return i18n.t("legal:errors.required");
}

const sellerSiretMessage = (): string => i18n.t("legal:errors.siret_seller");
const routingSellerMessage = (): string => i18n.t("legal:errors.routing_seller");
const routingClientMessage = (): string => i18n.t("legal:errors.routing_client");
const publicSiretRequiredMessage = (): string => i18n.t("legal:errors.public_siret_required");
const clientLengthMessage = (): string => i18n.t("legal:errors.client_length");
const clientCheckMessage = (): string => i18n.t("legal:errors.client_check");
const clientFrSirenRequired = (): string => i18n.t("legal:errors.client_fr_siren_required");
const countryMessage = (): string => i18n.t("legal:errors.country_code");
const serviceCodeLengthMessage = (): string => i18n.t("organisations:edit.errors.service_code_max");
const nameRequired = (): string => i18n.t("legal:errors.name_required");
const NAME_MAX = 100;
const SERVICE_CODE_MAX = 100;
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
  if (!/^\d{14}$/.test(siret)) return sellerSiretMessage();
  return isValidSirenSiret(siret) ? null : sellerSiretMessage();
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
    return clientLengthMessage();
  }
  return isValidSirenSiret(siren) ? null : clientCheckMessage();
}

// Email de contact d'agence (D-03/D-08) : vide = effacement. Le DTO serveur (IsEmail) reste l'autorité.
export function contactEmailInvalidMessage(): string {
  return i18n.t("legal:errors.contact_email_invalid");
}
export function contactEmailMissingHint(): string {
  return i18n.t("legal:errors.contact_email_missing_hint");
}
// Refus 409 SIREN_MISMATCH du PATCH /orgs/me/settings : un SIRET d'un autre SIREN que celui de la connexion à la
// plateforme agréée. Retourne le message traduit (langue active à l'appel), ou null pour toute autre erreur.
export function sirenMismatchMessage(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const { status, body } = error as { status?: unknown; body?: unknown };
  if (status !== 409 || typeof body !== "object" || body === null) return null;
  return (body as { code?: unknown }).code === EINVOICE_ERROR_CODE.SIREN_MISMATCH ? i18n.t("legal:errors.siren_mismatch") : null;
}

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
    if (values[field].trim() === "") errors[field] = requiredMessage();
  }
  const country = values.legalCountry.trim();
  if (country === "") errors.legalCountry = requiredMessage();
  else if (!COUNTRY_PATTERN.test(country)) errors.legalCountry = countryMessage();
  const routing = values.routingAddress.trim();
  if (routing !== "" && !isValidRoutingAddress(routing, normalizeSiren(values.siret))) {
    errors.routingAddress = routingSellerMessage();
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
    // Messages zod : fonction évaluée au moment du parse, pour suivre la langue active.
    name: z.string().trim().min(1, { error: nameRequired }).max(NAME_MAX),
    siren: z.string().optional(),
    country: z.string().trim().regex(COUNTRY_PATTERN, { error: countryMessage }),
    street: z.string().trim().optional(),
    postalCode: z.string().trim().optional(),
    city: z.string().trim().optional(),
    isPublicEntity: z.boolean(),
    routingAddress: z.string(),
    // D-15 : code service Chorus Pro (facultatif, 100 caractères max comme le DTO serveur).
    serviceCode: z.string().trim().max(SERVICE_CODE_MAX, { error: serviceCodeLengthMessage }).optional(),
  })
  .superRefine((values, ctx) => {
    const message = validateClientSiren(values.siren ?? "");
    if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["siren"], message });
    const routing = values.routingAddress.trim();
    if (routing !== "" && !isValidRoutingAddress(routing, normalizeSiren(values.siren ?? ""))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["routingAddress"], message: routingClientMessage() });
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
    if (values[field].trim() === "") errors[field] = requiredMessage();
  }
  const isFrench = isFrenchLegalCountry(values.country);
  if (strict && isFrench && values.isPublicEntity && normalizeSiren(values.siren).length !== SIRET_LENGTH) {
    errors.siren = publicSiretRequiredMessage();
  } else if (normalizeSiren(values.siren) === "") {
    if (isFrench) errors.siren = clientFrSirenRequired();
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
  // D-15 : omis s'il est inchangé ou si l'entité n'est pas publique ; null efface.
  serviceCode?: string | null;
}

const emptyToNull = (v: string | undefined): string | null => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

/** Corps PATCH d'un non-owner : seuls nom et adresse (siren, pays, entité publique, routage, code service sont owner-only, 403 sinon). */
export function toNonOwnerClientOrgPatch(
  patch: ClientOrgPatch,
): Pick<ClientOrgPatch, "name" | "street" | "postalCode" | "city"> {
  return { name: patch.name, street: patch.street, postalCode: patch.postalCode, city: patch.city };
}

/** Corps PATCH : SIREN normalisé et omis si vide (le serveur rejette ""), adresses vides -> null, champs de réforme neutralisés hors France (D-11).
 * Le code service (D-15) n'est envoyé que s'il a changé par rapport à `savedServiceCode` et que l'entité reste publique :
 * champ masqué = valeur stockée conservée, jamais effacée en silence. */
export function toClientOrgPatch(values: ClientOrgEditValues, savedServiceCode?: string | null): ClientOrgPatch {
  const siren = normalizeSiren(values.siren ?? "");
  const country = values.country.trim().toUpperCase();
  const isFrench = isFrenchLegalCountry(country);
  const serviceCode = emptyToNull(values.serviceCode);
  const serviceCodeChanged = isFrench && values.isPublicEntity && serviceCode !== emptyToNull(savedServiceCode ?? undefined);
  return {
    name: values.name.trim(),
    ...(siren === "" ? {} : { siren }),
    country,
    street: emptyToNull(values.street),
    postalCode: emptyToNull(values.postalCode),
    city: emptyToNull(values.city),
    isPublicEntity: isFrench && values.isPublicEntity,
    routingAddress: isFrench ? emptyToNull(values.routingAddress) : null,
    ...(serviceCodeChanged ? { serviceCode } : {}),
  };
}

/** Libellé d'une catégorie d'opération dans la langue active (les libellés de @kessel/shared restent en français). */
export function operationCategoryLabel(category: OperationCategory): string {
  if (category === "SERVICES") return i18n.t("legal:operation_category.services");
  if (category === "GOODS") return i18n.t("legal:operation_category.goods");
  return i18n.t("legal:operation_category.mixed");
}
