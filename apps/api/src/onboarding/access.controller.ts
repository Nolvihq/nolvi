import { Body, Controller, Get, HttpCode, Inject, Post, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { AccessStateDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { AccessService } from "./access.service";
import { AcceptLegalDto } from "./dto/accept-legal.dto";
import { AllowPendingTerms } from "./terms.guard";

const ACCEPT_LIMIT = 10;
const ACCEPT_TTL_MS = 60_000;

// GET /api/me/access et POST /api/me/legal-acceptances (RGPD-03, D-07, D-23).
// Tout membre authentifié avec une org active ; user et org viennent uniquement de la session.
// Exemptées de TermsGuard : ce sont les routes par lesquelles un compte en attente découvre et lève le blocage.
@AllowPendingTerms()
@Controller("api/me")
export class AccessController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(AccessService) private readonly access: AccessService) {}

  @Get("access")
  async getAccess(@Session() session: UserSession<typeof auth>): Promise<AccessStateDto> {
    return this.access.getState(session.user.id, requireOrg(session));
  }

  // Garde ciblée (pas de ThrottlerGuard global) : seule l'écriture est limitée, pas la lecture de l'état.
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: ACCEPT_LIMIT, ttl: ACCEPT_TTL_MS } })
  @Post("legal-acceptances")
  @HttpCode(200)
  async acceptLegal(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: AcceptLegalDto,
  ): Promise<AccessStateDto> {
    return this.access.accept(session.user.id, requireOrg(session), dto);
  }
}
