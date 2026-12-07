import {
  DEFAULT_SSO_JIT_ROLE,
  normalizeSsoDomains,
  SSO_ERROR_CODE,
  SSO_JIT_ROLES,
  SSO_PROVIDER_ID_PATTERN,
  type CreateSsoProviderInput,
  type SsoJitRole,
} from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";

// Règles pures du formulaire SSO (SSO-01) : format, erreurs d'API, état de la page. Aucun message du serveur
// n'est affiché : le texte vient de `body.code` (puis du statut), comme `authErrorMessage`.

const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTPS_PROTOCOL = "https:";

export function isSsoProviderIdInput(value: string): boolean {
  return SSO_PROVIDER_ID_PATTERN.test(value);
}

// https seul dans le formulaire (UI-SPEC) : le serveur accepte aussi la boucle locale en http pour le développement,
// mais l'owner d'une instance publique ne doit pas pouvoir saisir un émetteur en clair.
export function isHttpsIssuer(value: string): boolean {
  try {
    return new URL(value).protocol === HTTPS_PROTOCOL;
  } catch {
    // Chaîne vide ou sans schéma : pas une adresse.
    return false;
  }
}

// Aperçu avant l'enregistrement : le serveur renvoie l'adresse réelle (redirectURI) qui la remplace ensuite.
export function redirectUriPreview(origin: string, providerId: string): string {
  if (!isSsoProviderIdInput(providerId)) return "";
  return `${origin}/api/auth/sso/callback/${providerId}`;
}

export type SsoErrorMessageKey =
  | "settings-sso:errors.provider_id_taken"
  | "settings-sso:errors.provider_id_reserved"
  | "settings-sso:errors.provider_exists"
  | "settings-sso:errors.origin_not_allowed"
  | "settings-sso:errors.discovery_failed"
  | "settings-sso:errors.no_signing_keys"
  | "settings-sso:errors.identity_locked"
  | "settings-sso:errors.forbidden"
  | "settings-sso:errors.rate_limited"
  | "settings-sso:errors.generic";

function errorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body;
  if (typeof body !== "object" || body === null) return null;
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

// Clés littérales : les garde-fous i18n lisent chaque clé, aucune n'est construite à partir du code reçu.
export function ssoErrorMessageKey(error: unknown): SsoErrorMessageKey {
  switch (errorCode(error)) {
    case SSO_ERROR_CODE.PROVIDER_ID_TAKEN:
      return "settings-sso:errors.provider_id_taken";
    case SSO_ERROR_CODE.PROVIDER_ID_RESERVED:
      return "settings-sso:errors.provider_id_reserved";
    case SSO_ERROR_CODE.PROVIDER_EXISTS:
      return "settings-sso:errors.provider_exists";
    case SSO_ERROR_CODE.ORIGIN_NOT_ALLOWED:
      return "settings-sso:errors.origin_not_allowed";
    case SSO_ERROR_CODE.DISCOVERY_FAILED:
      return "settings-sso:errors.discovery_failed";
    case SSO_ERROR_CODE.NO_SIGNING_KEYS:
      return "settings-sso:errors.no_signing_keys";
    case SSO_ERROR_CODE.IDENTITY_LOCKED:
      return "settings-sso:errors.identity_locked";
  }
  if (error instanceof ApiError) {
    if (error.status === HTTP_FORBIDDEN) return "settings-sso:errors.forbidden";
    if (error.status === HTTP_TOO_MANY_REQUESTS) return "settings-sso:errors.rate_limited";
  }
  return "settings-sso:errors.generic";
}

export type SsoField = "providerId" | "issuer" | "clientId" | "clientSecret" | "domains";

// Champ à marquer invalide et à focaliser quand l'erreur du serveur le désigne.
export function ssoErrorField(error: unknown): "providerId" | "issuer" | null {
  switch (errorCode(error)) {
    case SSO_ERROR_CODE.PROVIDER_ID_TAKEN:
    case SSO_ERROR_CODE.PROVIDER_ID_RESERVED:
      return "providerId";
    case SSO_ERROR_CODE.ORIGIN_NOT_ALLOWED:
    case SSO_ERROR_CODE.DISCOVERY_FAILED:
    case SSO_ERROR_CODE.NO_SIGNING_KEYS:
      return "issuer";
    default:
      return null;
  }
}

export interface SsoFormValues {
  providerId: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Saisie brute, séparée par des virgules. */
  domains: string;
  jitEnabled: boolean;
  jitRole: SsoJitRole;
}

export const EMPTY_SSO_FORM_VALUES: SsoFormValues = {
  providerId: "",
  issuer: "",
  clientId: "",
  clientSecret: "",
  domains: "",
  jitEnabled: false,
  jitRole: DEFAULT_SSO_JIT_ROLE,
};

export type SsoFieldErrorKind = "required" | "format";
export type SsoFormErrors = Partial<Record<SsoField, SsoFieldErrorKind>>;

// Ordre du formulaire : le premier champ invalide reçoit le focus.
const SSO_FIELD_ORDER: readonly SsoField[] = ["providerId", "issuer", "clientId", "clientSecret", "domains"];

export function validateSsoField(field: SsoField, values: SsoFormValues): SsoFieldErrorKind | null {
  switch (field) {
    case "providerId":
      // Pas de réécriture silencieuse : une majuscule est une erreur de format, l'identifiant est définitif.
      if (values.providerId === "") return "required";
      return isSsoProviderIdInput(values.providerId) ? null : "format";
    case "issuer": {
      const issuer = values.issuer.trim();
      if (issuer === "") return "required";
      return isHttpsIssuer(issuer) ? null : "format";
    }
    case "clientId":
      return values.clientId.trim() === "" ? "required" : null;
    case "clientSecret":
      return values.clientSecret.trim() === "" ? "required" : null;
    case "domains":
      if (values.domains.replaceAll(",", "").trim() === "") return "required";
      return normalizeSsoDomains(values.domains) === null ? "format" : null;
  }
}

export function validateSsoForm(values: SsoFormValues): SsoFormErrors {
  const errors: SsoFormErrors = {};
  for (const field of SSO_FIELD_ORDER) {
    const kind = validateSsoField(field, values);
    if (kind !== null) errors[field] = kind;
  }
  return errors;
}

export function firstInvalidSsoField(errors: SsoFormErrors): SsoField | null {
  return SSO_FIELD_ORDER.find((field) => errors[field] !== undefined) ?? null;
}

// Rôle conservé même interrupteur éteint (retrouvé si on le rallume), mais jitEnabled part à false.
export function toCreateSsoInput(values: SsoFormValues): CreateSsoProviderInput | null {
  if (firstInvalidSsoField(validateSsoForm(values)) !== null) return null;
  const domains = normalizeSsoDomains(values.domains);
  if (domains === null) return null;
  return {
    providerId: values.providerId,
    issuer: values.issuer.trim(),
    clientId: values.clientId.trim(),
    clientSecret: values.clientSecret.trim(),
    domains,
    jitEnabled: values.jitEnabled,
    jitRole: values.jitRole,
  };
}

// Libellé résolu à l'appel : il suit la langue active.
export function jitRoleLabel(role: SsoJitRole): string {
  return role === "member" ? i18n.t("consent:roles.member") : i18n.t("consent:roles.viewer");
}

// Choix du rôle des comptes créés à la volée : lecteur d'abord, membre ensuite, jamais propriétaire (D3).
export function jitRoleOptions(): { value: SsoJitRole; label: string }[] {
  return SSO_JIT_ROLES.map((value) => ({ value, label: jitRoleLabel(value) }));
}

export type SsoPageState = "loading" | "forbidden" | "error" | "empty" | "create" | "read";

export interface SsoPageStateInput {
  isRoleLoading: boolean;
  isOwner: boolean;
  isError: boolean;
  isPending: boolean;
  hasProvider: boolean;
  isCreating: boolean;
}

// Un seul état à la fois. Un non-owner ne voit jamais de donnée, et la création est inatteignable dès qu'un
// fournisseur existe (D8) : le serveur refuse aussi un second fournisseur (provider_exists).
export function ssoPageState(input: SsoPageStateInput): SsoPageState {
  if (input.isRoleLoading) return "loading";
  if (!input.isOwner) return "forbidden";
  if (input.hasProvider) return "read";
  if (input.isError) return "error";
  if (input.isPending) return "loading";
  return input.isCreating ? "create" : "empty";
}
