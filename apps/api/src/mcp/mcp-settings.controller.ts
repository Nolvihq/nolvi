import { Body, Controller, Get, Inject, Patch } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth, mcpResourceUrl } from "@kessel/auth";
import { forOrg } from "@kessel/db";
import type { McpSettingsDto } from "@kessel/shared";
import { InstanceConfigService } from "../instance/instance-config.service";
import { requireOrg } from "../shared/require-org";
import { UpdateMcpSettingsDto } from "./dto/update-mcp-settings.dto";

// GET + PATCH /api/settings/mcp (D-05, U-04, U-11).
//   - GET   : tous les membres (interrupteur, adresse du serveur MCP telle que publiée par l'API, jamais composée
//             par le web).
//   - PATCH : @OrgRoles(["owner"]) ; l'org vient uniquement de la session (T-05-39).
// Distinct du réglage IA (/api/orgs/me/ai) : couper l'IA de Kessel ne touche pas au MCP, l'assistant est l'IA de
// l'utilisateur. Le guard MCP et le consentement relisent `mcpEnabled` en base à chaque appel : pas de cache ici.
@Controller("api/settings/mcp")
export class McpSettingsController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(InstanceConfigService) private readonly instance: InstanceConfigService) {}

  @Get()
  async get(@Session() session: UserSession<typeof auth>): Promise<McpSettingsDto> {
    return this.settings(requireOrg(session));
  }

  @OrgRoles(["owner"])
  @Patch()
  async update(@Session() session: UserSession<typeof auth>, @Body() dto: UpdateMcpSettingsDto): Promise<McpSettingsDto> {
    const orgId = requireOrg(session);
    await forOrg(orgId).organization.update({ where: { id: orgId }, data: { mcpEnabled: dto.enabled } });
    return this.settings(orgId);
  }

  private async settings(orgId: string): Promise<McpSettingsDto> {
    const org = await forOrg(orgId).organization.findUnique({ where: { id: orgId }, select: { mcpEnabled: true } });
    return {
      enabled: (org as { mcpEnabled: boolean } | null)?.mcpEnabled ?? false,
      url: mcpResourceUrl(),
      publicUrlIsLocal: this.instance.get().publicUrlIsLocal,
    };
  }
}
