import { Injectable, NotFoundException } from "@nestjs/common";
import { basePrisma, forOrg } from "@kessel/db";
import type { McpConnectionDto } from "@kessel/shared";

// Connexions d'assistants d'une org : liste et révocation (MCP-04, D-04, U-17, U-21).
//
// Sécurité :
//  - Liste : l'owner voit toutes les connexions de l'org, les autres uniquement les leurs.
//  - Révocation : un non-owner ne révoque que les siennes ; connexion inconnue, d'une autre org ou d'un autre
//    utilisateur : 404 uniforme (anti-énumération, T-05-37).
//  - La révocation coupe les trois choses qui font vivre un jeton (T-05-38, Pitfall 2) : le consentement, les
//    refresh tokens (revoked = now()) et la McpConnection que le guard exige à chaque appel. Une seule transaction :
//    pas d'état intermédiaire où le consentement est parti mais la connexion reste.
//  - Les tables oauth* appartiennent au plugin OAuth de Better Auth (hors schema.prisma) : SQL paramétré.

const OWNER_ROLE = "owner";

interface UserRow {
  id: string;
  name: string | null;
  email: string;
}

@Injectable()
export class McpConnectionsService {
  async list(orgId: string, userId: string, role: string): Promise<McpConnectionDto[]> {
    const rows = await forOrg(orgId).mcpConnection.findMany({
      where: role === OWNER_ROLE ? {} : { userId },
    });
    const labels = await this.userLabels(rows.map((row) => row.userId));

    const dtos = rows.map((row) => ({
      id: row.id,
      clientName: row.clientName,
      userId: row.userId,
      userLabel: labels.get(row.userId) ?? row.userId,
      readOnly: row.readOnly,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    }));
    return dtos.sort(compareByLastUse);
  }

  async revoke(orgId: string, actorUserId: string, actorRole: string, id: string): Promise<void> {
    const connection = await forOrg(orgId).mcpConnection.findFirst({ where: { id } });
    if (!connection || (actorRole !== OWNER_ROLE && connection.userId !== actorUserId)) {
      throw new NotFoundException();
    }
    const { userId, clientId } = connection;

    await basePrisma.$transaction([
      basePrisma.$executeRaw`DELETE FROM "oauthConsent" WHERE "userId" = ${userId} AND "clientId" = ${clientId} AND "referenceId" = ${orgId}`,
      basePrisma.$executeRaw`UPDATE "oauthRefreshToken" SET "revoked" = now() WHERE "userId" = ${userId} AND "clientId" = ${clientId} AND "referenceId" = ${orgId} AND "revoked" IS NULL`,
      basePrisma.$executeRaw`DELETE FROM "oauthAccessToken" WHERE "userId" = ${userId} AND "clientId" = ${clientId} AND "referenceId" = ${orgId}`,
      basePrisma.mcpConnection.deleteMany({ where: { id, orgId } }),
    ]);
  }

  // Nom du compte, sinon son email. Table `user` possédée par Better Auth : requête SQL paramétrée (comme getMemberRole).
  private async userLabels(userIds: string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const users = await basePrisma.$queryRaw<UserRow[]>`
      SELECT "id", "name", "email" FROM "user" WHERE "id" = ANY(${[...new Set(userIds)]}::text[])
    `;
    return new Map(users.map((user) => [user.id, user.name?.trim() ? user.name : user.email]));
  }
}

// Dernière utilisation décroissante ; jamais utilisées en dernier, de la plus récente créée à la plus ancienne.
function compareByLastUse(a: McpConnectionDto, b: McpConnectionDto): number {
  if (a.lastUsedAt !== null && b.lastUsedAt !== null) return b.lastUsedAt.localeCompare(a.lastUsedAt);
  if (a.lastUsedAt !== null) return -1;
  if (b.lastUsedAt !== null) return 1;
  return b.createdAt.localeCompare(a.createdAt);
}
