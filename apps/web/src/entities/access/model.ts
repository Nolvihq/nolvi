import { DEFAULT_BRAND_COLOR, isValidBrandColor, type AccessStateDto, type OperationCategory } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { normalizeSiren, validateSellerLegalForm } from "@/entities/legal/model";
import type { OnboardingSettingsPatch } from "./api";

// Décision de garde d'accès (UI-SPEC U-01) : fonction pure, testable sans DOM.
// Ordre : chargement, échec, textes en attente, assistant (owner seulement), application.
// Échec fermé : une erreur de chargement, ou une réponse sans état, n'ouvre jamais l'application.

export const ONBOARDING_PATH = "/onboarding";
// Consentement d'un assistant IA (05-12) : l'owner dont l'assistant n'est pas terminé y reste, la demande
// OAuth signée est valable 10 minutes et se perdrait dans la redirection.
export const CONSENT_PATH = "/consent";

export type AccessDecision = "loading" | "error" | "accept" | "onboarding" | "app";

interface AccessDecisionInput {
  state: AccessStateDto | null;
  status: "pending" | "error" | "success";
  path: string;
}

export function accessDecision({ state, status, path }: AccessDecisionInput): AccessDecision {
  if (status === "pending") return "loading";
  if (status === "error" || state === null) return "error";
  if (state.pendingTerms.length > 0) return "accept";
  const isWizardExempt = path === ONBOARDING_PATH || path === CONSENT_PATH;
  if (state.role === "owner" && !state.onboardingCompleted && !isWizardExempt) return "onboarding";
  return "app";
}

/** Nom pré-rempli à l'écran 1 : jamais le nom provisoire (l'email de l'inscription, donc avec @). */
export function initialOrgName(savedName: string | undefined): string {
  if (!savedName || savedName.includes("@")) return "";
  return savedName;
}

// === Assistant d'onboarding : écrans 2 et 3 ===
// « Enregistrer et continuer » n'enregistre que ce qui est saisi : un champ vide n'est ni envoyé ni
// signalé, un champ saisi invalide bloque avec l'erreur de champ existante (validateSellerLegalForm).

export const DEFAULT_LEGAL_COUNTRY = "FR";
export const DEFAULT_OPERATION_CATEGORY: OperationCategory = "SERVICES";
export const DEFAULT_VAT_REGIME = "FRANCHISE";
/** Résolu à l'appel : la langue peut changer entre deux rendus. */
export function brandColorInvalidMessage(): string {
  return i18n.t("shell:onboarding.brand_color_invalid");
}

export interface LegalStepValues {
  siret: string;
  legalStreet: string;
  legalPostalCode: string;
  legalCity: string;
  legalCountry: string;
  defaultOperationCategory: OperationCategory;
  vatRegime: string;
}

export interface LegalStepSaved {
  siret: string | null;
  legalStreet: string | null;
  legalPostalCode: string | null;
  legalCity: string | null;
  legalCountry: string | null;
  defaultOperationCategory: OperationCategory | null;
  vatRegime: string | null;
}

export type LegalStepErrors = Partial<Record<"siret" | "legalStreet" | "legalPostalCode" | "legalCity" | "legalCountry", string>>;

const LEGAL_TEXT_FIELDS = ["siret", "legalStreet", "legalPostalCode", "legalCity", "legalCountry"] as const;

/** Valeurs de départ de l'écran 2 : ce qui est enregistré, avec les défauts des réglages. */
export function legalStepInitial(saved: LegalStepSaved): LegalStepValues {
  return {
    siret: saved.siret ?? "",
    legalStreet: saved.legalStreet ?? "",
    legalPostalCode: saved.legalPostalCode ?? "",
    legalCity: saved.legalCity ?? "",
    legalCountry: saved.legalCountry ?? DEFAULT_LEGAL_COUNTRY,
    defaultOperationCategory: saved.defaultOperationCategory ?? DEFAULT_OPERATION_CATEGORY,
    vatRegime: saved.vatRegime ?? DEFAULT_VAT_REGIME,
  };
}

/** Erreurs des seuls champs saisis ; `savedSiret` évite de bloquer un SIRET hérité inchangé. */
export function legalStepErrors(values: LegalStepValues, savedSiret: string | null): LegalStepErrors {
  const found = validateSellerLegalForm({ ...values, vatOnDebits: false, routingAddress: "" }, savedSiret);
  const errors: LegalStepErrors = {};
  for (const field of LEGAL_TEXT_FIELDS) {
    const message = found[field];
    if (message && values[field].trim() !== "") errors[field] = message;
  }
  return errors;
}

/** Champs saisis, non vides et modifiés par rapport à `initial` : rien d'autre n'est envoyé. */
export function legalStepPatch(values: LegalStepValues, initial: LegalStepValues): OnboardingSettingsPatch {
  const patch: OnboardingSettingsPatch = {};
  const siret = normalizeSiren(values.siret);
  if (siret !== "" && siret !== normalizeSiren(initial.siret)) patch.siret = siret;
  for (const field of ["legalStreet", "legalPostalCode", "legalCity"] as const) {
    const value = values[field].trim();
    if (value !== "" && value !== initial[field].trim()) patch[field] = value;
  }
  const country = values.legalCountry.trim().toUpperCase();
  if (country !== "" && country !== initial.legalCountry.trim().toUpperCase()) patch.legalCountry = country;
  if (values.defaultOperationCategory !== initial.defaultOperationCategory) {
    patch.defaultOperationCategory = values.defaultOperationCategory;
  }
  if (values.vatRegime !== initial.vatRegime) patch.vatRegime = values.vatRegime;
  return patch;
}

export interface BrandingStepValues {
  logo: string;
  brandColor: string;
}

export function brandingStepInitial(saved: { logo: string | null; brandColor: string | null }): BrandingStepValues {
  return { logo: saved.logo ?? "", brandColor: saved.brandColor ?? DEFAULT_BRAND_COLOR };
}

/** Message d'erreur de la couleur saisie, ou null (UX : le serveur reste l'autorité). */
export function brandingStepColorError(brandColor: string): string | null {
  const value = brandColor.trim();
  return value === "" || isValidBrandColor(value) ? null : brandColorInvalidMessage();
}

export function brandingStepPatch(values: BrandingStepValues, initial: BrandingStepValues): OnboardingSettingsPatch {
  const patch: OnboardingSettingsPatch = {};
  const logo = values.logo.trim();
  if (logo !== "" && logo !== initial.logo.trim()) patch.logo = logo;
  const color = values.brandColor.trim();
  if (color !== "" && color !== initial.brandColor.trim()) patch.brandColor = color;
  return patch;
}
