import { Body, Controller, Delete, Get, HttpCode, Inject, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { fromNodeHeaders } from "better-auth/node";
import type { IncomingMessage } from "node:http";
import type { auth } from "@nolvi/auth";
import type { SsoDomainVerificationDto, SsoProviderDto, SsoSettingsDto } from "@nolvi/shared";
import { requireOrg } from "../shared/require-org";
import { CreateSsoProviderDto } from "./dto/create-sso-provider.dto";
import { UpdateSsoProviderDto } from "./dto/update-sso-provider.dto";
import { SsoService } from "./sso.service";

// Lecture, création, modification et suppression du fournisseur SSO de l'org (SSO-01). @OrgRoles(["owner"]) sur CHAQUE route, GET compris : un membre ou un lecteur
// ne lit pas la configuration du fournisseur. L'org vient uniquement de la session (T-02.2-25), jamais du corps.
@Controller("api/orgs/me/sso")
export class SsoController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(SsoService) private readonly svc: SsoService) {}

  @OrgRoles(["owner"])
  @Get()
  get(@Session() session: UserSession<typeof auth>): Promise<SsoSettingsDto> {
    return this.svc.get(requireOrg(session));
  }

  @OrgRoles(["owner"])
  @Post()
  create(
    @Session() session: UserSession<typeof auth>,
    @Req() req: IncomingMessage,
    @Body() dto: CreateSsoProviderDto,
  ): Promise<SsoProviderDto> {
    return this.svc.create(requireOrg(session), fromNodeHeaders(req.headers), dto);
  }

  @OrgRoles(["owner"])
  @Patch()
  update(
    @Session() session: UserSession<typeof auth>,
    @Req() req: IncomingMessage,
    @Body() dto: UpdateSsoProviderDto,
  ): Promise<SsoProviderDto> {
    return this.svc.update(requireOrg(session), fromNodeHeaders(req.headers), dto);
  }

  // D9 : jeton et noms des TXT à publier. Une lecture, car émettre un jeton est idempotent tant qu'il est actif : la route
  // écrit au plus une ligne `verification` par fournisseur et par validité du jeton (7 jours), réservée à l'owner (IN-03).
  @OrgRoles(["owner"])
  @Get("domain-verification")
  domainVerification(
    @Session() session: UserSession<typeof auth>,
    @Req() req: IncomingMessage,
  ): Promise<SsoDomainVerificationDto> {
    return this.svc.domainVerification(requireOrg(session), fromNodeHeaders(req.headers));
  }

  // D9 : prouve les domaines (le plugin interroge le DNS). 200 avec le fournisseur relu, pas le 204 du plugin.
  // Limitée à 10 par minute (T-02.2-63) : chaque appel fait jusqu'à 10 requêtes DNS (une par domaine listé).
  @OrgRoles(["owner"])
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post("domain-verification/verify")
  @HttpCode(200)
  verifyDomains(@Session() session: UserSession<typeof auth>, @Req() req: IncomingMessage): Promise<SsoProviderDto> {
    return this.svc.verifyDomains(requireOrg(session), fromNodeHeaders(req.headers));
  }

  @OrgRoles(["owner"])
  @Delete()
  @HttpCode(204)
  remove(@Session() session: UserSession<typeof auth>, @Req() req: IncomingMessage): Promise<void> {
    return this.svc.remove(requireOrg(session), fromNodeHeaders(req.headers), session.user.id);
  }
}
