import { sso } from "@better-auth/sso";
import type { SSOUserResolution, SSOUserResolutionInput } from "@better-auth/sso";
import { APIError, type DBTransactionAdapter } from "better-auth";
import { SSO_DOMAIN_VERIFICATION_PREFIX, SSO_PROVIDER_ID_PATTERN, isSsoJitRole } from "@nolvi/shared";
import { oauthIssuerUrl } from "./oauth";
import { SSO_REFUSED_CODE, decideSsoResolution } from "./sso-policy";

// Connexion unique (SSO) OIDC générique : @better-auth/sso 1.7.28, au même numéro que better-auth (D1).
//
// Le plugin crée la table `ssoProvider` (par runBetterAuthMigrations, jamais par Prisma) et expose la connexion
// `/sign-in/sso` et le retour `/sso/callback/:providerId`. Ses valeurs par défaut les plus dangereuses sont fermées ici :
// - un seul fournisseur par compte (D8, défense en profondeur : la règle « un par organisation » vit dans le contrôleur) ;
// - aucun ajout de membre à partir du domaine de l'email (le domaine restreint, il n'aiguille pas, D2) ;
// - aucune route de gestion en HTTP : seul le contrôleur Nest réservé au propriétaire crée, modifie et supprime un
//   fournisseur, en appelant `auth.api.*` (disabledPaths ne s'applique qu'au routeur HTTP, pas aux appels serveur).
// Le SAML reste hors de l'édition gratuite (D7) : la route de métadonnées est fermée ici, les autres par un hook avant.

// Chemins fermés en HTTP (correspondance exacte, sans le préfixe /api/auth).
export const SSO_DISABLED_PATHS = [
  // Gestion des fournisseurs : réservée au contrôleur du propriétaire.
  "/sso/register",
  "/sso/providers",
  "/sso/get-provider",
  "/sso/update-provider",
  "/sso/delete-provider",
  // Vérification de domaine (D9) : fermée en HTTP, atteinte seulement par le contrôleur du propriétaire, qui appelle
  // `auth.api.requestDomainVerification` et `auth.api.verifyDomain` (disabledPaths ne vise que le routeur HTTP).
  "/sso/request-domain-verification",
  "/sso/verify-domain",
  // Métadonnées du fournisseur de service SAML : fermées en édition gratuite (D7).
  "/sso/saml2/sp/metadata",
  // Retour partagé : inutilisé, aucune option `redirectURI` n'est posée (chaque fournisseur a son retour dédié).
  "/sso/callback",
] as const;

// Rôle donné par défaut à un compte créé à la première connexion (D3).
const DEFAULT_JIT_ROLE = "viewer";

// URI de retour déclarée chez le fournisseur d'identité : le préfixe /api/auth fait partie de l'URL de base du plugin
// (A4, vérifié dans `getOIDCRedirectURI`). Chaque fournisseur a son retour dédié, sans option `redirectURI` partagée.
export function ssoRedirectUri(providerId: string): string {
  return `${oauthIssuerUrl()}/sso/callback/${providerId}`;
}

interface SsoProviderRow {
  organizationId: string | null;
  domain: string;
  jitEnabled: boolean | null;
  jitRole: string | null;
  // D10 : NULL (ligne antérieure à la colonne) vaut « pas de confiance ».
  trustIdpEmail: boolean | null;
  // D9 : NULL (ligne antérieure à la vérification de domaine) vaut « non prouvé ».
  domainVerified: boolean | null;
}

async function readProvider(database: DBTransactionAdapter, providerId: string): Promise<SsoProviderRow | null> {
  return database.findOne<SsoProviderRow>({ model: "ssoProvider", where: [{ field: "providerId", value: providerId }] });
}

async function isOrgMember(database: DBTransactionAdapter, organizationId: string, userId: string): Promise<boolean> {
  const row = await database.findOne<{ id: string }>({
    model: "member",
    where: [
      { field: "organizationId", value: organizationId },
      { field: "userId", value: userId },
    ],
  });
  return row !== null;
}

// Adhésion de l'utilisateur à une organisation autre que celle du fournisseur (H1).
async function hasOtherOrgMembership(database: DBTransactionAdapter, organizationId: string, userId: string): Promise<boolean> {
  const rows = await database.findMany<{ organizationId: string }>({
    model: "member",
    where: [{ field: "userId", value: userId }],
  });
  return rows.some((row) => row.organizationId !== organizationId);
}

// Identités (sub) du fournisseur d'identité déjà liées à cet utilisateur pour ce fournisseur Nolvi (CR-01).
async function readBoundAccountIds(database: DBTransactionAdapter, providerId: string, userId: string): Promise<string[]> {
  const rows = await database.findMany<{ accountId: string }>({
    model: "account",
    where: [
      { field: "userId", value: userId },
      { field: "providerId", value: providerId },
    ],
  });
  return rows.map((row) => row.accountId);
}

// Résolution de l'utilisateur à chaque connexion SSO (D2, D3), dans la transaction du retour. Les lectures passent par
// l'adaptateur transactionnel reçu. Un fournisseur introuvable ou sans organisation lève : le plugin le transforme en
// SSO_USER_RESOLUTION_FAILED, la connexion échoue fermée.
export async function resolveSsoUser(
  input: SSOUserResolutionInput,
  { database }: { database: DBTransactionAdapter },
): Promise<SSOUserResolution> {
  const provider = await readProvider(database, input.providerId);
  if (!provider?.organizationId) throw new Error("fournisseur SSO introuvable ou sans organisation");
  const email = input.providerUser.email.trim().toLowerCase();
  // D10 : les revendications de l'id_token vérifié, jamais `providerUser.emailVerified` que le plugin force à faux.
  // Le SAML est fermé (D7) et n'a pas d'id_token : sans revendication, la politique refuse (échec fermé).
  const idTokenClaims: Record<string, unknown> = input.protocol === "oidc" ? input.verifiedIdTokenClaims : {};
  const existing = await database.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  const isMember = existing ? await isOrgMember(database, provider.organizationId, existing.id) : false;
  const otherOrg = existing ? await hasOtherOrgMembership(database, provider.organizationId, existing.id) : false;
  const boundAccountIds = existing ? await readBoundAccountIds(database, input.providerId, existing.id) : [];
  const decision = decideSsoResolution({
    email: input.providerUser.email,
    providerDomains: provider.domain,
    existingUserId: existing?.id ?? null,
    isMemberOfProviderOrg: isMember,
    hasOtherOrgMembership: otherOrg,
    boundAccountIds,
    incomingAccountId: input.accountKey.accountId,
    jitEnabled: provider.jitEnabled,
    jitRole: provider.jitRole,
    trustIdpEmail: provider.trustIdpEmail,
    idTokenEmailVerified: idTokenClaims.email_verified,
    idTokenEmail: idTokenClaims.email,
    domainVerified: provider.domainVerified,
  });
  if (decision.action !== "reject") return decision;
  // D5 : la raison précise reste ici, au journal (ni email ni identifiant) ; le navigateur ne reçoit que le code unique.
  console.warn("Nolvi : connexion SSO refusée", decision.reason);
  return { action: "reject", code: decision.code };
}

const SSO_CALLBACK_PATH_PREFIX = "/sso/callback/";

// Identifiant du fournisseur quand le contexte du hook est celui du retour SSO, sinon null. Les hooks de base de
// données reçoivent le contexte de l'endpoint en cours : le chemin et le paramètre de route disent d'où vient l'appel.
export function ssoCallbackProviderId(context: unknown): string | null {
  const ctx = context as { path?: unknown; params?: { providerId?: unknown } } | null | undefined;
  if (typeof ctx?.path !== "string" || !ctx.path.startsWith(SSO_CALLBACK_PATH_PREFIX)) return null;
  const providerId = ctx.params?.providerId;
  return typeof providerId === "string" && SSO_PROVIDER_ID_PATTERN.test(providerId) ? providerId : null;
}

// Contextes d'endpoint dont le retour SSO est en train de créer un utilisateur. La marque vit aussi longtemps que le
// contexte de la requête : aucun nettoyage, aucune fuite. Elle lie l'adhésion à la volée à un utilisateur créé par CE
// retour : un ancien membre retiré, retrouvé par son compte SSO, n'est jamais réadmis par la création à la volée (D3).
const ssoUserCreations = new WeakSet<object>();

export function markSsoUserCreation(context: unknown): void {
  if (typeof context === "object" && context !== null) ssoUserCreations.add(context);
}

export function isSsoUserCreation(context: unknown): boolean {
  return typeof context === "object" && context !== null && ssoUserCreations.has(context);
}

function membershipRefused(): APIError {
  console.warn("Nolvi : connexion SSO refusée", "sso_membership_refused");
  return new APIError("FORBIDDEN", { code: SSO_REFUSED_CODE });
}

// Organisation active de la session ouverte par une connexion SSO : celle du fournisseur (D2), pas l'adhésion la plus
// ancienne (l'org personnelle du membre). Un utilisateur créé par ce retour reçoit son adhésion ici si la création à la
// volée est ouverte (D3) : rôle viewer ou member, jamais owner, dans la transaction du retour, donc annulée avec lui.
// Dans tous les autres cas sans adhésion, l'erreur annule la transaction : aucune session n'est ouverte.
export async function ssoSessionOrganization(
  database: DBTransactionAdapter,
  params: { providerId: string; userId: string; isNewUser: boolean },
): Promise<string> {
  const provider = await readProvider(database, params.providerId);
  if (!provider?.organizationId) throw membershipRefused();
  const organizationId = provider.organizationId;
  if (await isOrgMember(database, organizationId, params.userId)) return organizationId;
  if (!params.isNewUser || provider.jitEnabled !== true || !isSsoJitRole(provider.jitRole)) throw membershipRefused();
  await database.create({
    model: "member",
    data: { organizationId, userId: params.userId, role: provider.jitRole, createdAt: new Date() },
  });
  return organizationId;
}

export function ssoPlugin() {
  return sso({
    resolveUser: resolveSsoUser,
    providersLimit: 1,
    organizationProvisioning: { disabled: true },
    // D9 : aucune connexion ni liaison tant que le propriétaire n'a pas prouvé ses domaines par un TXT DNS. Un jeton et un
    // drapeau `domainVerified` par fournisseur ; le plugin remet le drapeau à faux quand la chaîne `domain` change.
    domainVerification: { enabled: true, tokenPrefix: SSO_DOMAIN_VERIFICATION_PREFIX },
    schema: {
      ssoProvider: {
        additionalFields: {
          // Création du compte et de l'adhésion à la première connexion (D3) : fermé tant que le propriétaire ne l'ouvre pas.
          jitEnabled: { type: "boolean", required: false, defaultValue: false },
          jitRole: { type: "string", required: false, defaultValue: DEFAULT_JIT_ROLE },
          // D10 : l'email de l'IdP est accepté tel quel seulement si le propriétaire fait confiance au fournisseur ;
          // sinon l'id_token doit dire email_verified true. Fermé par défaut, et une valeur NULL est fermée aussi.
          trustIdpEmail: { type: "boolean", required: false, defaultValue: false },
        },
      },
    },
  });
}
