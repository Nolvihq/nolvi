import { emailDomainOf, isSsoJitRole, normalizeSsoDomains } from "@nolvi/shared";

// Politique de connexion SSO, en fonction pure : qui peut se connecter par le fournisseur, et qui peut être créé.
//
// D2 : un compte existant n'est lié que s'il est déjà membre de l'organisation du fournisseur ET si le domaine de
// son email figure parmi ceux du fournisseur ; le domaine restreint, il ne route jamais. D3 : un inconnu n'est créé
// que si le propriétaire a activé la création à la volée, avec le rôle viewer ou member, jamais owner. Aucune E/S ici :
// les specs e2e des plans 02.2-03 et 02.2-04 ne prouvent que le branchement. Tout ce qui manque ou paraît altéré
// est refusé, il n'y a pas de rôle par défaut.

export type SsoRejectCode =
  | "sso_email_missing"
  | "sso_domain_not_allowed"
  | "sso_not_a_member"
  | "sso_jit_disabled"
  | "sso_jit_role_invalid";

export interface SsoResolutionInput {
  email: unknown;
  /** Colonne `domain` de la ligne du fournisseur : liste séparée par des virgules, relue telle que stockée. */
  providerDomains: unknown;
  existingUserId: string | null;
  isMemberOfProviderOrg: boolean;
  jitEnabled: unknown;
  jitRole: unknown;
}

/** Les trois formes de résultat que `resolveUser` du plugin accepte. */
export type SsoResolution =
  | { action: "continue" }
  | { action: "link"; userId: string; profile: "preserve" }
  | { action: "reject"; code: SsoRejectCode };

function reject(code: SsoRejectCode): SsoResolution {
  return { action: "reject", code };
}

export function decideSsoResolution(input: SsoResolutionInput): SsoResolution {
  const emailDomain = emailDomainOf(input.email);
  if (emailDomain === null) return reject("sso_email_missing");

  const providerDomains = typeof input.providerDomains === "string" ? normalizeSsoDomains(input.providerDomains) : null;
  if (providerDomains === null || !providerDomains.includes(emailDomain)) return reject("sso_domain_not_allowed");

  if (input.existingUserId !== null) {
    if (!input.isMemberOfProviderOrg) return reject("sso_not_a_member");
    return { action: "link", userId: input.existingUserId, profile: "preserve" };
  }

  if (input.jitEnabled !== true) return reject("sso_jit_disabled");
  if (!isSsoJitRole(input.jitRole)) return reject("sso_jit_role_invalid");
  return { action: "continue" };
}
