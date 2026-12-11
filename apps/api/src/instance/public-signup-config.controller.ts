import { Controller, Get, Header, Inject, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { PublicSignupConfigDto } from "@nolvi/shared";
import { InstanceConfigService } from "./instance-config.service";

// GET /api/public/signup-config : permet au formulaire d'inscription de s'adapter (mode, premier compte,
// captcha, SMTP). Public par construction : @AllowAnonymous() hors de l'AuthGuard global, throttlé
// (T-04-09). La réponse se limite aux clés de PublicSignupConfigDto (T-04-07). no-store : un proxy ou un CDN
// ne doit pas resservir une copie périmée après un changement du mode d'inscription ou du compte de démo.
@Controller("api/public/signup-config")
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class PublicSignupConfigController {
  constructor(@Inject(InstanceConfigService) private readonly instance: InstanceConfigService) {}

  @AllowAnonymous()
  @Get()
  @Header("Cache-Control", "no-store")
  getSignupConfig(): Promise<PublicSignupConfigDto> {
    return this.instance.publicSignupConfig();
  }
}
