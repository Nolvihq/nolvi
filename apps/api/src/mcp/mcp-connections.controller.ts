import { Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Param } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { auth } from "@kessel/auth";
import type { McpConnectionDto } from "@kessel/shared";
import { getMemberRole } from "../rbac/member-role";
import { ExemptFromRolesGuard } from "../rbac/roles.guard";
import { requireOrg } from "../shared/require-org";
import { McpConnectionsService } from "./mcp-connections.service";

// GET + DELETE /api/settings/mcp-connections (MCP-04, D-04). Tous les rôles : chacun gère ses connexions, l'owner
// celles de toute l'org. L'org vient uniquement de la session.
// Exempté du RolesGuard global : un lecteur peut consentir (donc doit pouvoir révoquer) sa propre connexion ; le
// contrôle d'appartenance et de rôle est refait ici, relu en base, et le service borne ce que chaque rôle atteint.
@Controller("api/settings/mcp-connections")
@ExemptFromRolesGuard()
export class McpConnectionsController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(McpConnectionsService) private readonly connections: McpConnectionsService) {}

  @Get()
  async list(@Session() session: UserSession<typeof auth>): Promise<McpConnectionDto[]> {
    const orgId = requireOrg(session);
    const role = await this.memberRole(orgId, session.user.id);
    return this.connections.list(orgId, session.user.id, role);
  }

  @Delete(":id")
  @HttpCode(204)
  async revoke(@Session() session: UserSession<typeof auth>, @Param("id") id: string): Promise<void> {
    const orgId = requireOrg(session);
    const role = await this.memberRole(orgId, session.user.id);
    await this.connections.revoke(orgId, session.user.id, role, id);
  }

  // Session résiduelle d'un compte qui n'est plus membre : refus (fail closed).
  private async memberRole(orgId: string, userId: string): Promise<string> {
    const role = await getMemberRole(orgId, userId);
    if (role === null) throw new ForbiddenException();
    return role;
  }
}
