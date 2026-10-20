import { basePrisma } from "@kessel/db";

// Email de contact public d'une agence (D-03, D-08).
// Source unique : Organization.contactEmail, saisi volontairement par l'owner. AUCUN repli sur l'email
// de connexion de l'owner (donnée personnelle de compte, pas une adresse publique d'agence).
// Non renseigné ou org inconnue -> null (page 410 : nom d'agence seul ; emails sans Reply-To).
export async function resolveOrgContactEmail(orgId: string): Promise<string | null> {
  const org = await basePrisma.organization.findUnique({
    where: { id: orgId },
    select: { contactEmail: true },
  });
  return org?.contactEmail ?? null;
}
