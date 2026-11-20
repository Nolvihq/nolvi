import { Controller, HttpCode, Inject, Post } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { AccessStateDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { AccessService } from "./access.service";

// POST /api/orgs/me/onboarding/complete (ONB-05, D-06b, D-12) : l'owner termine l'assistant de premier
// lancement. Org lue dans la session, jamais dans le corps.
@Controller("api/orgs/me")
export class OnboardingController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(AccessService) private readonly access: AccessService) {}

  @OrgRoles(["owner"])
  @Post("onboarding/complete")
  @HttpCode(200)
  async completeOnboarding(@Session() session: UserSession<typeof auth>): Promise<AccessStateDto> {
    return this.access.completeOnboarding(session.user.id, requireOrg(session));
  }
}
