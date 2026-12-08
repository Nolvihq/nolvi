import {
  DEFAULT_SSO_JIT_ROLE,
  normalizeSsoDomains,
  SSO_ERROR_CODE,
  SSO_JIT_ROLES,
  SSO_PROVIDER_ID_PATTERN,
  type CreateSsoProviderInput,
  type SsoJitRole,
  type SsoProviderDto,
  type UpdateSsoProviderInput,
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

// === Preuve DNS des domaines (D9) ===

export type SsoVerificationMessageKey =
  | "settings-sso:errors.domain_verification_failed_for"
  | "settings-sso:errors.domain_verification_failed"
  | "settings-sso:errors.domain_already_verified"
  | "settings-sso:errors.domain_verification_expired"
  | "settings-sso:errors.forbidden"
  | "settings-sso:errors.rate_limited"
  | "settings-sso:errors.verify_generic";

export interface SsoVerificationError {
  messageKey: SsoVerificationMessageKey;
  /** Domaine en échec, seulement s'il figure parmi ceux du fournisseur. */
  domain: string | null;
  /** Ce que la page relit : le fournisseur (déjà prouvé) ou le jeton (expiré). */
  refresh: "provider" | "token" | null;
}

function failedDomain(error: unknown, domains: readonly string[]): string | null {
  if (!(error instanceof ApiError) || typeof error.body !== "object" || error.body === null) return null;
  const domain = (error.body as { domain?: unknown }).domain;
  return typeof domain === "string" && domains.includes(domain) ? domain : null;
}

// Le texte du serveur n'est jamais affiché : la clé vient du code et du statut. Le domaine du corps est une donnée non
// fiable, gardée seulement si elle est l'un des domaines du fournisseur. Clés littérales pour les gardes i18n.
export function ssoVerificationError(error: unknown, domains: readonly string[]): SsoVerificationError {
  switch (errorCode(error)) {
    case SSO_ERROR_CODE.DOMAIN_VERIFICATION_FAILED: {
      const domain = failedDomain(error, domains);
      return domain === null
        ? { messageKey: "settings-sso:errors.domain_verification_failed", domain: null, refresh: null }
        : { messageKey: "settings-sso:errors.domain_verification_failed_for", domain, refresh: null };
    }
    case SSO_ERROR_CODE.DOMAIN_ALREADY_VERIFIED:
      return { messageKey: "settings-sso:errors.domain_already_verified", domain: null, refresh: "provider" };
    case SSO_ERROR_CODE.DOMAIN_VERIFICATION_EXPIRED:
      return { messageKey: "settings-sso:errors.domain_verification_expired", domain: null, refresh: "token" };
  }
  if (error instanceof ApiError) {
    if (error.status === HTTP_FORBIDDEN) return { messageKey: "settings-sso:errors.forbidden", domain: null, refresh: null };
    if (error.status === HTTP_TOO_MANY_REQUESTS) {
      return { messageKey: "settings-sso:errors.rate_limited", domain: null, refresh: null };
    }
  }
  return { messageKey: "settings-sso:errors.verify_generic", domain: null, refresh: null };
}

export type SsoField = "providerId" | "issuer" | "clientId" | "clientSecret" | "domains";

// Champ à marquer invalide et à focaliser quand l'erreur du serveur le désigne.
export function ssoErrorField(error: unknown): "providerId" | "issuer" | "clientId" | null {
  switch (errorCode(error)) {
    case SSO_ERROR_CODE.IDENTITY_LOCKED:
      return "clientId";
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
  /** D10 : accepter l'adresse de l'IdP sans email_verified. Décochée par défaut. */
  trustIdpEmail: boolean;
}

export const EMPTY_SSO_FORM_VALUES: SsoFormValues = {
  providerId: "",
  issuer: "",
  clientId: "",
  clientSecret: "",
  domains: "",
  jitEnabled: false,
  jitRole: DEFAULT_SSO_JIT_ROLE,
  trustIdpEmail: false,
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
    trustIdpEmail: values.trustIdpEmail,
  };
}

// Valeurs de départ de l'édition : l'identifiant et l'émetteur ne servent qu'à l'affichage (figés à la création,
// plan 02.2-06). Le secret et l'identifiant client restent vides : le secret n'est jamais relu (D6).
export function ssoFormValuesFromProvider(provider: SsoProviderDto): SsoFormValues {
  return {
    providerId: provider.providerId,
    issuer: provider.issuer,
    clientId: "",
    clientSecret: "",
    domains: provider.domains.join(", "),
    jitEnabled: provider.jitEnabled,
    jitRole: provider.jitRole,
    trustIdpEmail: provider.trustIdpEmail,
  };
}

// En édition, seuls les domaines se valident : un identifiant client ou un secret vide signifie « conserver ».
export function validateSsoEditForm(values: SsoFormValues): SsoFormErrors {
  const kind = validateSsoField("domains", values);
  return kind === null ? {} : { domains: kind };
}

function sameDomains(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((domain) => right.includes(domain));
}

// Ne garde que ce qui change : un champ vide n'est jamais envoyé (le serveur conserve alors la valeur stockée),
// et ni l'émetteur ni l'identifiant du fournisseur ne partent jamais (UpdateSsoProviderInput n'en porte pas).
// Rend null si les domaines saisis sont invalides.
export function buildSsoUpdate(initial: SsoProviderDto, form: SsoFormValues): UpdateSsoProviderInput | null {
  const domains = normalizeSsoDomains(form.domains);
  if (domains === null) return null;
  const update: UpdateSsoProviderInput = {};
  const clientId = form.clientId.trim();
  const clientSecret = form.clientSecret.trim();
  if (clientId !== "") update.clientId = clientId;
  if (clientSecret !== "") update.clientSecret = clientSecret;
  if (!sameDomains(domains, initial.domains)) update.domains = domains;
  if (form.jitEnabled !== initial.jitEnabled) update.jitEnabled = form.jitEnabled;
  if (form.jitRole !== initial.jitRole) update.jitRole = form.jitRole;
  // D10 : la confiance dans l'email de l'IdP ne part que si la case a changé.
  if (form.trustIdpEmail !== initial.trustIdpEmail) update.trustIdpEmail = form.trustIdpEmail;
  return update;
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
