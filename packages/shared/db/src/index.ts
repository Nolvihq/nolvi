// @kessel/db — surface publique UNIQUE du package db (FOUND-05).
// Prisma + Kysely sont instanciés et confinés ICI ; les autres packages ne consomment que cette API.
export { basePrisma, db, closeDb } from "./client";
export { forOrg } from "./tenant-client";
export type { DB } from "./types";
// Export TYPE-ONLY des types générés Prisma (aucune valeur runtime : le client brut reste confiné, FOUND-05).
export type { Prisma } from "@prisma/client";
// Sentinelle SEULE (pas le namespace Prisma) : écrire NULL dans une colonne Json nullable (ex. Invoice.deliveryAddress).
import { Prisma as PrismaNamespace } from "@prisma/client";
export const DbNull = PrismaNamespace.DbNull;
// Forme d'un create sous forOrg : orgId est injecté par withOrgData, donc absent du payload.
export type OrgScopedCreate<T extends { orgId: string }> = Omit<T, "orgId">;
