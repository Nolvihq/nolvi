// @nolvi/shared/contracts/sso — Contrat de la connexion unique OIDC (phase 02.2), source unique front/back.
//
// Règles partagées par le formulaire du propriétaire (web), l'écran de connexion, les DTO de l'API et la
// politique d'authentification : D2 (un compte n'est lié que si son email appartient à un domaine listé),
// D3 (création à la volée seulement en viewer ou member, jamais owner), D5 (le fournisseur est choisi par son
// identifiant, jamais par email, domaine ou slug), D8 (un seul fournisseur par instance).
// TypeScript PUR : aucun import de framework, aucune dépendance.

// === Identifiant de fournisseur (D5) ===

/** Minuscules, chiffres et tirets, 3 à 32 caractères. L'identifiant sert d'URL de rappel : il reste simple. */
export const SSO_PROVIDER_ID_PATTERN = /^[a-z0-9-]{3,32}$/;

// === Rôles de création à la volée (D3) ===

/** Rôles que la création à la volée peut attribuer. `owner` et `admin` n'y figurent jamais. */
export const SSO_JIT_ROLES = ["viewer", "member"] as const;
export type SsoJitRole = (typeof SSO_JIT_ROLES)[number];

export const DEFAULT_SSO_JIT_ROLE: SsoJitRole = "viewer";

export function isSsoJitRole(value: unknown): value is SsoJitRole {
  return typeof value === "string" && (SSO_JIT_ROLES as readonly string[]).includes(value);
}

// === Domaines ===

/** Nombre maximal de domaines d'email listés sur le fournisseur. */
export const SSO_MAX_DOMAINS = 10;

const MAX_HOSTNAME_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;
const MIN_TLD_LENGTH = 2;
const LABEL_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const TLD_PATTERN = /^[a-z]+$/;

/** Nom d'hôte déjà en minuscules : au moins deux étiquettes, dernière étiquette alphabétique. */
function isHostname(host: string): boolean {
  if (host.length === 0 || host.length > MAX_HOSTNAME_LENGTH) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((label) => label.length <= MAX_LABEL_LENGTH && LABEL_PATTERN.test(label))) return false;
  const tld = labels[labels.length - 1] ?? "";
  return tld.length >= MIN_TLD_LENGTH && TLD_PATTERN.test(tld);
}

/**
 * Domaine d'une adresse email, en minuscules, ou null si l'adresse n'a pas exactement un `@`, une partie locale
 * non vide et un domaine valide. Comparaison exacte : un sous-domaine n'est pas le domaine.
 */
export function emailDomainOf(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || !domain || !isHostname(domain)) return null;
  return domain;
}

/**
 * Liste de domaines normalisée (minuscules, sans doublon, ordre d'apparition), ou null si elle est vide, dépasse
 * SSO_MAX_DOMAINS ou contient une entrée qui n'est pas un nom d'hôte (joker, schéma, port, chemin, `@`).
 */
export function normalizeSsoDomains(raw: string | readonly string[]): string[] | null {
  const entries = typeof raw === "string" ? raw.split(",") : raw;
  const seen = new Set<string>();
  for (const entry of entries) {
    const domain = entry.trim().toLowerCase();
    if (domain.length > 0) seen.add(domain);
  }
  const domains = [...seen];
  if (domains.length === 0 || domains.length > SSO_MAX_DOMAINS) return null;
  return domains.every(isHostname) ? domains : null;
}

// === Preuve du domaine par DNS (D9) ===

/**
 * Préfixe de l'étiquette TXT : `_nolvi-sso-<providerId>`. Il alimente le plugin (`tokenPrefix`) et le nom montré au
 * propriétaire : une seule source, sinon le nom affiché ne serait pas celui que le plugin interroge. L'étiquette fait au
 * plus 43 caractères (identifiant de 32 au plus), sous la limite DNS de 63 que le plugin vérifie.
 */
export const SSO_DOMAIN_VERIFICATION_PREFIX = "nolvi-sso";

/** Identifiant de la ligne `verification` qui garde le jeton du fournisseur, le même que celui du plugin. */
export function ssoDomainVerificationIdentifier(providerId: string): string {
  return `_${SSO_DOMAIN_VERIFICATION_PREFIX}-${providerId}`;
}

/** Nom de l'enregistrement TXT à publier pour un domaine : `_<préfixe>-<providerId>.<domaine>`. */
export function ssoDomainVerificationRecordName(providerId: string, domain: string): string {
  return `${ssoDomainVerificationIdentifier(providerId)}.${domain}`;
}

// === Codes d'erreur (chaînes stables, rattachées aux textes par le web) ===

export const SSO_ERROR_CODE = {
  PROVIDER_ID_TAKEN: "provider_id_taken",
  PROVIDER_ID_RESERVED: "provider_id_reserved",
  PROVIDER_EXISTS: "provider_exists",
  ORIGIN_NOT_ALLOWED: "origin_not_allowed",
  DISCOVERY_FAILED: "discovery_failed",
  NO_SIGNING_KEYS: "no_signing_keys",
  IDENTITY_LOCKED: "identity_locked",
  // Preuve DNS des domaines (D9).
  DOMAIN_VERIFICATION_FAILED: "domain_verification_failed",
  DOMAIN_ALREADY_VERIFIED: "domain_already_verified",
  DOMAIN_VERIFICATION_EXPIRED: "domain_verification_expired",
} as const;
export type SsoErrorCode = (typeof SSO_ERROR_CODE)[keyof typeof SSO_ERROR_CODE];

// === DTO ===

/** Fournisseur tel que le propriétaire le voit : jamais le secret, seulement la fin de l'identifiant client. */
export interface SsoProviderDto {
  providerId: string;
  issuer: string;
  domains: string[];
  clientIdLastFour: string;
  jitEnabled: boolean;
  jitRole: SsoJitRole;
  /** D10 : le propriétaire fait confiance à l'email de l'IdP. Une valeur absente en base se lit faux. */
  trustIdpEmail: boolean;
  /** D9 : domaines prouvés par TXT DNS. Un seul drapeau pour tout le fournisseur (limite du plugin). */
  domainVerified: boolean;
  redirectURI: string;
}

/** Un enregistrement TXT à publier : le nom pour un domaine du fournisseur. */
export interface SsoDomainVerificationRecordDto {
  domain: string;
  name: string;
}

/**
 * Preuve de domaine à publier (D9). Limite du plugin : UN jeton et UN drapeau par fournisseur, pas par domaine. Chaque
 * domaine listé reçoit donc un enregistrement de même valeur, et la preuve n'aboutit que si tous répondent.
 */
export interface SsoDomainVerificationDto {
  value: string;
  records: SsoDomainVerificationRecordDto[];
}

/** Corps du GET propriétaire : l'absence de fournisseur est un null explicite, jamais une réponse vide. */
export interface SsoSettingsDto {
  provider: SsoProviderDto | null;
}

export interface CreateSsoProviderInput {
  providerId: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  domains: string[];
  jitEnabled: boolean;
  jitRole: SsoJitRole;
  /** D10 : faux par défaut côté serveur, les clients écrits avant ce champ continuent de fonctionner. */
  trustIdpEmail?: boolean;
}

/** Ni `issuer` ni `providerId` : les deux sont figés à la création. */
export interface UpdateSsoProviderInput {
  clientId?: string;
  clientSecret?: string;
  domains?: string[];
  jitEnabled?: boolean;
  jitRole?: SsoJitRole;
  trustIdpEmail?: boolean;
}

/** Réponse publique de l'écran de connexion : seul l'identifiant à envoyer est révélé (D5). */
export interface PublicSsoConfigDto {
  available: boolean;
  providerId?: string;
}
