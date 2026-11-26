import { Controller, Get, Inject } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { EInvoicingReadinessDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { EInvoicingReadinessService } from "./readiness.service";

// api/einvoicing/readiness : état de préparation à la facturation électronique (EINV-07, D-11, D-12).
//
// RBAC : réservé à l'owner (OrgRoles owner) : un membre ou un lecteur reçoit 403. Aucune route /api/v1 ni outil MCP
// n'expose cette lecture. Scoping : orgId = requireOrg(session), seule entrée du service.
@Controller("api/einvoicing/readiness")
export class EInvoicingReadinessController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(EInvoicingReadinessService) private readonly svc: EInvoicingReadinessService) {}

  @OrgRoles(["owner"])
  @Get()
  async get(@Session() session: UserSession<typeof auth>): Promise<EInvoicingReadinessDto> {
    return this.svc.getForOwner(requireOrg(session));
  }
}
