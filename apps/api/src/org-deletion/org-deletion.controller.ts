import { Body, Controller, HttpCode, Inject, Post, Req } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { fromNodeHeaders } from "better-auth/node";
import type { IncomingHttpHeaders } from "node:http";
import { auth } from "@kessel/auth";
import { AllowPendingTerms } from "../onboarding/terms.guard";
import { DeleteOrgDto } from "./dto/delete-org.dto";
import { OrgDeletionService } from "./org-deletion.service";

// Suppression immédiate et irréversible de l'organisation et du compte de l'owner (RGPD-02, D-16, D-17, D-18).
// L'org vient toujours de la session, jamais du corps. Réservée à l'owner.
@Controller("api/orgs/me/deletion")
export class OrgDeletionController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(OrgDeletionService) private readonly deletion: OrgDeletionService) {}

  // Exempté de TermsGuard (décision d'Anis, 2026-11-21) : un owner qui refuse de nouveaux textes doit pouvoir
  // supprimer son organisation.
  @OrgRoles(["owner"])
  @AllowPendingTerms()
  @Post()
  @HttpCode(204)
  async remove(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: DeleteOrgDto,
    @Req() req: { headers: IncomingHttpHeaders },
  ): Promise<void> {
    await this.deletion.deleteOrg(
      session,
      { password: dto.password, orgName: dto.orgName, keepInvoices: dto.keepInvoices === true },
      fromNodeHeaders(req.headers),
    );
  }
}
