import { Controller, Get, Header, Inject, InternalServerErrorException, NotFoundException, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { altchaSecretFromEnv, createAltchaChallenge } from "@kessel/auth";
import { InstanceConfigService } from "./instance-config.service";

// GET /api/public/altcha/challenge : défi ALTCHA signé pour le widget du formulaire d'inscription (ONB-03,
// D-10). Public par construction : @AllowAnonymous() hors de l'AuthGuard global, throttlé (T-04-80).
// Aucun cookie, aucune ressource tierce. Captcha désactivé : 404, comme si la route n'existait pas.
@Controller("api/public/altcha")
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class AltchaChallengeController {
  constructor(@Inject(InstanceConfigService) private readonly instance: InstanceConfigService) {}

  @AllowAnonymous()
  @Get("challenge")
  @Header("Cache-Control", "no-store")
  async getChallenge(): Promise<object> {
    if (!this.instance.get().captchaEnabled) throw new NotFoundException();
    const secret = altchaSecretFromEnv(process.env);
    if (secret === null) throw new InternalServerErrorException();
    return createAltchaChallenge(secret);
  }
}
