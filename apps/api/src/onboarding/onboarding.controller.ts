import { Controller, ForbiddenException, Get, HttpCode, Inject, Post } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { AccessStateDto, FirstRunChecklistDto } from "@kessel/shared";
import { getMemberRole } from "../rbac/member-role";
import { requireOrg } from "../shared/require-org";
import { AccessService } from "./access.service";
import { ChecklistService } from "./checklist.service";

// POST /api/orgs/me/onboarding/complete (ONB-05, D-06b, D-12) : l'owner termine l'assistant de premier
// lancement. GET /api/orgs/me/checklist (ONB-06, D-14) : checklist dérivée de l'état réel, pour tous les
// membres ; aucune route n'écrit la checklist. Org lue dans la session, jamais dans le corps.
@Controller("api/orgs/me")
export class OnboardingController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(ChecklistService) private readonly checklist: ChecklistService,
  ) {}

  @OrgRoles(["owner"])
  @Post("onboarding/complete")
  @HttpCode(200)
  async completeOnboarding(@Session() session: UserSession<typeof auth>): Promise<AccessStateDto> {
    return this.access.completeOnboarding(session.user.id, requireOrg(session));
  }

  @Get("checklist")
  async getChecklist(@Session() session: UserSession<typeof auth>): Promise<FirstRunChecklistDto> {
    const orgId = requireOrg(session);
    const role = await getMemberRole(orgId, session.user.id);
    if (role === null) throw new ForbiddenException("Not a member of the active organization.");
    return this.checklist.get(orgId, role);
  }
}
