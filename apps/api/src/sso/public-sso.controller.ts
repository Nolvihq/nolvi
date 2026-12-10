import { Controller, Get, Inject, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { PublicSsoConfigDto } from "@nolvi/shared";
import { SsoService } from "./sso.service";

// Disponibilité publique du SSO : l'écran de connexion sait s'il doit proposer le SSO. Public par construction :
// @AllowAnonymous() hors de l'AuthGuard global, limité à 30 par minute (T-02.2-26). La réponse se limite aux clés de
// PublicSsoConfigDto : seul l'identifiant du fournisseur est révélé, et seulement s'il est unique (D5).
@Controller("api/public/sso")
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class PublicSsoController {
  constructor(@Inject(SsoService) private readonly svc: SsoService) {}

  @AllowAnonymous()
  @Get()
  getPublicConfig(): Promise<PublicSsoConfigDto> {
    return this.svc.publicConfig();
  }
}
