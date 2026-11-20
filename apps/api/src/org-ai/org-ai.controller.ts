import { Body, Controller, Get, Inject, Patch } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { OrgAiSettingsDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { OrgAiService } from "./org-ai.service";
import { UpdateOrgAiDto } from "./dto/update-org-ai.dto";

// GET + PATCH /api/orgs/me/ai (ONB-07, D-26, D-27).
//   - GET   : tous les membres (fournisseur, modèle, région, usage lisibles).
//   - PATCH : @OrgRoles(["owner"]) ; l'org vient uniquement de la session (T-04-28).
@Controller("api/orgs/me/ai")
export class OrgAiController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(OrgAiService) private readonly svc: OrgAiService) {}

  @Get()
  async get(@Session() session: UserSession<typeof auth>): Promise<Omit<OrgAiSettingsDto, "usage">> {
    return this.svc.getSettings(requireOrg(session));
  }

  @OrgRoles(["owner"])
  @Patch()
  async update(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: UpdateOrgAiDto,
  ): Promise<Omit<OrgAiSettingsDto, "usage">> {
    return this.svc.setEnabled(requireOrg(session), dto.enabled);
  }
}
