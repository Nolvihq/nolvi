import { emailDomainOf, isSsoJitRole, normalizeSsoDomains } from "@nolvi/shared";

// Politique de connexion SSO, en fonction pure : qui peut se connecter par le fournisseur, et qui peut être créé.
//
// D10 : sauf confiance explicite du propriétaire dans le fournisseur, l'id_token doit déclarer `email_verified` à true
// (booléen seulement) et, s'il porte une revendication `email`, c'est celle du fournisseur. Une ligne antérieure à la
// colonne `trustIdpEmail` (NULL) est sans confiance.
//
// D2 : un compte existant n'est lié que s'il est déjà membre de l'organisation du fournisseur ET si le domaine de
// son email figure parmi ceux du fournisseur, ET s'il n'appartient à aucune autre organisation (H1) ET s'il n'est pas déjà lié à une autre identité de ce fournisseur ; le domaine restreint, il ne route jamais. D3 : un inconnu n'est créé
// que si le propriétaire a activé la création à la volée, avec le rôle viewer ou member, jamais owner. Aucune E/S ici :
// les specs e2e des plans 02.2-03 et 02.2-04 ne prouvent que le branchement. Tout ce qui manque ou paraît altéré
// est refusé, il n'y a pas de rôle par défaut.

/** Code unique de tout refus de politique, seul à sortir dans l'URL de retour : la page ne dit jamais pourquoi (D5). */
export const SSO_REFUSED_CODE = "sso_refused";

/** Raison précise du refus : réservée au journal du serveur, jamais renvoyée au navigateur. */
export type SsoRejectReason =
  | "sso_email_missing"
  | "sso_domain_not_allowed"
  | "sso_domain_unverified"
  | "sso_email_unverified"
  | "sso_not_a_member"
  | "sso_multi_org_member"
  | "sso_identity_conflict"
  | "sso_jit_disabled"
  | "sso_jit_role_invalid";

export interface SsoResolutionInput {
  email: unknown;
  /** Colonne `domain` de la ligne du fournisseur : liste séparée par des virgules, relue telle que stockée. */
  providerDomains: unknown;
  existingUserId: string | null;
  isMemberOfProviderOrg: boolean;
  /** Vrai si l'utilisateur a une adhésion dans une organisation autre que celle du fournisseur. */
  hasOtherOrgMembership: unknown;
  /** `accountId` (sub du fournisseur d'identité) des lignes `account` de cet utilisateur pour CE fournisseur. */
  boundAccountIds: unknown;
  /** `sub` de l'identité qui se présente à cette connexion. */
  incomingAccountId: unknown;
  jitEnabled: unknown;
  jitRole: unknown;
  /** D10 : le propriétaire fait confiance à l'email de l'IdP. Seul le booléen `true` compte, NULL est « non ». */
  trustIdpEmail: unknown;
  /** D10 : revendication `email_verified` de l'id_token vérifié. Seul le booléen `true` compte. */
  idTokenEmailVerified: unknown;
  /** D10 : revendication `email` de l'id_token vérifié, absente chez certains IdP (l'email vient alors du userinfo). */
  idTokenEmail: unknown;
  /** D9 : domaines du fournisseur prouvés par TXT DNS. Seul le booléen `true` compte, NULL (ligne antérieure) est « non ». */
  domainVerified: unknown;
}

/** Les trois formes de résultat que `resolveUser` du plugin accepte. */
export type SsoResolution =
  | { action: "continue" }
  | { action: "link"; userId: string; profile: "preserve" }
  | { action: "reject"; code: typeof SSO_REFUSED_CODE; reason: SsoRejectReason };

function reject(reason: SsoRejectReason): SsoResolution {
  return { action: "reject", code: SSO_REFUSED_CODE, reason };
}

function isSameEmail(claimed: unknown, email: unknown): boolean {
  return typeof claimed === "string" && typeof email === "string" && claimed.trim().toLowerCase() === email.trim().toLowerCase();
}

export function decideSsoResolution(input: SsoResolutionInput): SsoResolution {
  const emailDomain = emailDomainOf(input.email);
  if (emailDomain === null) return reject("sso_email_missing");

  const providerDomains = typeof input.providerDomains === "string" ? normalizeSsoDomains(input.providerDomains) : null;
  if (providerDomains === null || !providerDomains.includes(emailDomain)) return reject("sso_domain_not_allowed");

  // D9 (défense en profondeur) : le plugin refuse déjà le départ et le retour d'un fournisseur non prouvé. Cette règle
  // garde la liaison (D2) et la création à la volée (D3) fermées si l'option était un jour désactivée par erreur.
  if (input.domainVerified !== true) return reject("sso_domain_unverified");

  // D10 (M1) : sans confiance explicite du propriétaire, l'IdP doit déclarer l'email vérifié. Placé avant la branche
  // du compte existant : la liaison (D2) et la création à la volée (D3) sont couvertes par la même règle.
  if (input.trustIdpEmail !== true) {
    if (input.idTokenEmailVerified !== true) return reject("sso_email_unverified");
    // Le drapeau vérifié doit parler de l'adresse utilisée : une revendication `email` qui diffère de celle du
    // fournisseur d'identité (userinfo) est refusée. Absente ou nulle, elle est acceptée : certains IdP ne mettent que
    // `email_verified` dans l'id_token. Une revendication d'un autre type est illisible, donc refusée.
    const claimed = input.idTokenEmail;
    if (claimed !== undefined && claimed !== null && !isSameEmail(claimed, input.email)) return reject("sso_email_unverified");
  }

  if (input.existingUserId !== null) {
    if (!input.isMemberOfProviderOrg) return reject("sso_not_a_member");
    // H1 (défense en profondeur) : tout compte appartient à une seule organisation aujourd'hui. Si une porte s'ouvre
    // (invitations, création d'organisation), le propriétaire d'une org ne peut pas prendre le compte d'un membre d'une
    // autre. Une information absente ou illisible est refusée.
    if (input.hasOtherOrgMembership !== false) return reject("sso_multi_org_member");
    // CR-01 : un membre déjà lié à ce fournisseur ne se laisse pas relier à une autre identité (même email, autre sub).
    // Seule la liaison d'origine se reconnecte ; une liste absente ou une identité illisible sont refusées.
    const bound = Array.isArray(input.boundAccountIds) ? input.boundAccountIds : null;
    if (bound === null || bound.some((accountId: unknown) => accountId !== input.incomingAccountId)) {
      return reject("sso_identity_conflict");
    }
    return { action: "link", userId: input.existingUserId, profile: "preserve" };
  }

  if (input.jitEnabled !== true) return reject("sso_jit_disabled");
  if (!isSsoJitRole(input.jitRole)) return reject("sso_jit_role_invalid");
  return { action: "continue" };
}
