import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Put } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { EInvoiceConnectionDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { EInvoiceConnectionService } from "./einvoice-connection.service";
import { ConnectEInvoiceDto } from "./dto/connect-einvoice.dto";

// api/einvoicing/connection : connexion de l'org à la plateforme agréée (EINV-01, D-05, D-13).
//
// RBAC : TOUTES les routes sont réservées à l'owner (décorateur OrgRoles owner, A-11) : un membre reçoit 403. Aucune
// route /api/v1 ni outil MCP ne duplique ces opérations. Les identifiants ne sortent jamais : le DTO de sortie
// ne porte que l'état, la plateforme, l'environnement, les SIREN et les dates.
//
// Scoping : orgId = requireOrg(session) = activeOrganizationId canonique Better Auth, seule entrée du service.
@Controller("api/einvoicing/connection")
export class EInvoiceConnectionController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(EInvoiceConnectionService) private readonly svc: EInvoiceConnectionService) {}

  @OrgRoles(["owner"])
  @Get()
  async get(@Session() session: UserSession<typeof auth>): Promise<EInvoiceConnectionDto> {
    return this.svc.getForOwner(requireOrg(session));
  }

  @OrgRoles(["owner"])
  @Put()
  async connect(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: ConnectEInvoiceDto,
  ): Promise<EInvoiceConnectionDto> {
    return this.svc.connect(requireOrg(session), dto);
  }

  @OrgRoles(["owner"])
  @Post("test")
  @HttpCode(200)
  async test(@Session() session: UserSession<typeof auth>): Promise<EInvoiceConnectionDto> {
    return this.svc.test(requireOrg(session));
  }

  @OrgRoles(["owner"])
  @Delete()
  @HttpCode(204)
  async disconnect(@Session() session: UserSession<typeof auth>): Promise<void> {
    await this.svc.disconnect(requireOrg(session));
  }
}
