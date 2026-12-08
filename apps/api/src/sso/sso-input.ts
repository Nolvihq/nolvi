import {
  DEFAULT_SSO_JIT_ROLE,
  SSO_ERROR_CODE,
  isSsoJitRole,
  type SsoErrorCode,
  type SsoJitRole,
  type SsoProviderDto,
} from "@nolvi/shared";

// Aides pures du module SSO de l'API (plan 02.2-05) : rien ici n'importe @nolvi/auth, la spec unitaire tourne sans base.

/** Clés i18n des erreurs de gestion du fournisseur : des littéraux, que les gardes i18n savent lire (AGENTS.md). */
export const SSO_ERROR_I18N_KEY: Record<SsoErrorCode, string> = {
  [SSO_ERROR_CODE.PROVIDER_ID_TAKEN]: "api.sso.provider_id_taken",
  [SSO_ERROR_CODE.PROVIDER_ID_RESERVED]: "api.sso.provider_id_reserved",
  [SSO_ERROR_CODE.PROVIDER_EXISTS]: "api.sso.provider_exists",
  [SSO_ERROR_CODE.ORIGIN_NOT_ALLOWED]: "api.sso.origin_not_allowed",
  [SSO_ERROR_CODE.DISCOVERY_FAILED]: "api.sso.discovery_failed",
  [SSO_ERROR_CODE.NO_SIGNING_KEYS]: "api.sso.no_signing_keys",
  [SSO_ERROR_CODE.IDENTITY_LOCKED]: "api.sso.identity_locked",
  [SSO_ERROR_CODE.DOMAIN_VERIFICATION_FAILED]: "api.sso.domain_verification_failed",
  [SSO_ERROR_CODE.DOMAIN_ALREADY_VERIFIED]: "api.sso.domain_already_verified",
  [SSO_ERROR_CODE.DOMAIN_VERIFICATION_EXPIRED]: "api.sso.domain_verification_expired",
};

/** Clé de l'erreur du plugin que Nolvi ne sait pas nommer : texte générique traduit, jamais celui du plugin. */
export const SSO_GENERIC_I18N_KEY = "api.sso.generic";

/** Statut HTTP d'une erreur du plugin (APIError de Better Auth), ou null quand l'erreur n'en est pas une. */
export function pluginErrorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const status = (error as { statusCode?: unknown }).statusCode;
  return typeof status === "number" ? status : null;
}

/** Scopes demandés au fournisseur d'identité (D1) : jamais offline_access, aucun jeton de rafraîchissement. */
export const SSO_SCOPES = ["openid", "email", "profile"];

const LAST_FOUR = 4;

/** Ligne `ssoProvider` telle que l'adaptateur Better Auth la rend (oidcConfig est une chaîne JSON). */
export interface SsoProviderRow {
  providerId: string;
  issuer: string;
  domain: string;
  oidcConfig: string | { clientId?: unknown } | null;
  jitEnabled: boolean | null;
  jitRole: string | null;
  trustIdpEmail?: boolean | null;
  domainVerified?: boolean | null;
}

// Fin de l'identifiant client seulement : le secret et le reste de la configuration ne sortent jamais (D6).
function clientIdLastFour(oidcConfig: SsoProviderRow["oidcConfig"]): string {
  let config: { clientId?: unknown } | null = null;
  if (typeof oidcConfig === "string") {
    try {
      config = JSON.parse(oidcConfig) as { clientId?: unknown };
    } catch {
      config = null;
    }
  } else {
    config = oidcConfig;
  }
  const clientId = typeof config?.clientId === "string" ? config.clientId : "";
  return clientId.slice(-LAST_FOUR);
}

/** Construit le DTO champ par champ : jamais `oidcConfig`, `clientSecret`, `userId` ni `samlConfig` (D6). */
export function toSsoProviderDto(row: SsoProviderRow, redirectURI: string): SsoProviderDto {
  const jitRole: SsoJitRole = isSsoJitRole(row.jitRole) ? row.jitRole : DEFAULT_SSO_JIT_ROLE;
  return {
    providerId: row.providerId,
    issuer: row.issuer,
    domains: row.domain
      .split(",")
      .map((domain) => domain.trim())
      .filter((domain) => domain !== ""),
    clientIdLastFour: clientIdLastFour(row.oidcConfig),
    jitEnabled: row.jitEnabled === true,
    jitRole,
    // Échec fermé : une ligne antérieure à la colonne (NULL) se lit « pas de confiance ».
    trustIdpEmail: row.trustIdpEmail === true,
    // D9, échec fermé : NULL ou absent se lit « domaine non prouvé ».
    domainVerified: row.domainVerified === true,
    redirectURI,
  };
}

// Émetteur : https, ou http sur une machine locale seulement (même règle que isAllowedRedirectUri de @nolvi/auth).
// Le http en boucle locale sert au développement et au faux fournisseur des specs ; la garde du plugin reste en place
// et refuse tout hôte local ou privé dont l'origine n'est pas dans BETTER_AUTH_TRUSTED_ORIGINS. Le formulaire web,
// lui, n'accepte que https.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isAllowedSsoIssuer(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "" || url.hash !== "" || raw.includes("#")) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

// Erreurs de la découverte du plugin : le code `body.code` est stable, le texte ne l'est pas et ne sort jamais.
const ORIGIN_CODES: ReadonlySet<string> = new Set(["discovery_untrusted_origin", "discovery_private_host"]);
const DISCOVERY_CODES: ReadonlySet<string> = new Set([
  "discovery_not_found",
  "discovery_invalid_url",
  "oidc_endpoint_redirect",
  "discovery_invalid_json",
  "discovery_incomplete",
  "issuer_mismatch",
  "unsupported_token_auth_method",
  "discovery_timeout",
  "discovery_unexpected_error",
]);

// Messages du plugin @better-auth/sso 1.7.28 qui n'ont pas de code. Le pin exact de D1 les rend stables ; la spec
// unitaire échoue à la montée de version, ce qui force à les relire ici.
const MESSAGE_CODES: readonly (readonly [string, SsoErrorCode])[] = [
  ["is reserved and cannot be used", SSO_ERROR_CODE.PROVIDER_ID_RESERVED],
  ["providerId already exists", SSO_ERROR_CODE.PROVIDER_ID_TAKEN],
  ["maximum number of SSO providers", SSO_ERROR_CODE.PROVIDER_EXISTS],
  ["Cannot change SSO provider identity fields while linked accounts exist", SSO_ERROR_CODE.IDENTITY_LOCKED],
];

/** Code stable Nolvi d'une erreur du plugin SSO, ou null quand l'erreur n'en est pas une connue. */
export function mapSsoPluginError(error: unknown): SsoErrorCode | null {
  if (typeof error !== "object" || error === null) return null;
  const body = (error as { body?: { code?: unknown; message?: unknown } | null }).body;
  const code = typeof body?.code === "string" ? body.code : "";
  const rawMessage = body?.message ?? (error as { message?: unknown }).message;
  const message = typeof rawMessage === "string" ? rawMessage : "";

  if (ORIGIN_CODES.has(code)) return SSO_ERROR_CODE.ORIGIN_NOT_ALLOWED;
  if (code === "discovery_incomplete" && message.includes("jwks_uri")) return SSO_ERROR_CODE.NO_SIGNING_KEYS;
  if (DISCOVERY_CODES.has(code)) return SSO_ERROR_CODE.DISCOVERY_FAILED;
  return MESSAGE_CODES.find(([fragment]) => message.includes(fragment))?.[1] ?? null;
}

// === Preuve DNS des domaines (D9) ===

const BAD_GATEWAY_STATUS = 502;

// Message de @better-auth/sso 1.7.28 quand le TXT d'un domaine manque ou diffère : seul endroit qui nomme le domaine.
// Épinglé à cette version par la spec unitaire ; s'il change à la montée, seul le champ `domain` disparaît, le code et
// le message traduit restent (T-02.2-67).
const FAILED_DOMAIN_MESSAGE = /^Unable to verify domain ownership for (\S+)\. Try again later$/;

/** Erreur de preuve de domaine rendue sous un code stable, avec le domaine en échec quand il est sûr. */
export interface SsoVerificationFailure {
  code: SsoErrorCode;
  domain?: string;
}

/**
 * Code Nolvi d'une erreur de vérification du plugin, lu sur `body.code` et le statut, ou null pour le repli générique.
 * Le domaine n'est rendu que s'il appartient aux domaines du fournisseur : jamais un texte du plugin tel quel.
 */
export function mapSsoVerificationError(error: unknown, providerDomains: readonly string[]): SsoVerificationFailure | null {
  if (typeof error !== "object" || error === null) return null;
  const body = (error as { body?: { code?: unknown; message?: unknown } | null }).body;
  const code = typeof body?.code === "string" ? body.code : "";
  const status = pluginErrorStatus(error);

  if (code === "DOMAIN_VERIFIED") return { code: SSO_ERROR_CODE.DOMAIN_ALREADY_VERIFIED };
  if (code === "NO_PENDING_VERIFICATION") return { code: SSO_ERROR_CODE.DOMAIN_VERIFICATION_EXPIRED };
  // Un 500 sous le même code (node:dns absent) est une panne du serveur, pas une entrée à corriger.
  if (code !== "DOMAIN_VERIFICATION_FAILED" || status !== BAD_GATEWAY_STATUS) return null;

  const message = typeof body?.message === "string" ? body.message : "";
  const domain = FAILED_DOMAIN_MESSAGE.exec(message)?.[1];
  return domain !== undefined && providerDomains.includes(domain)
    ? { code: SSO_ERROR_CODE.DOMAIN_VERIFICATION_FAILED, domain }
    : { code: SSO_ERROR_CODE.DOMAIN_VERIFICATION_FAILED };
}
