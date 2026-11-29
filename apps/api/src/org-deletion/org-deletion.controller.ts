import { Body, Controller, HttpCode, Inject, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { fromNodeHeaders } from "better-auth/node";
import type { IncomingHttpHeaders } from "node:http";
import { auth } from "@kessel/auth";
import { AllowPendingTerms } from "../onboarding/terms.guard";
import { DeleteOrgDto } from "./dto/delete-org.dto";
import { OrgDeletionService } from "./org-deletion.service";

const DELETION_LIMIT = 5;
const DELETION_TTL_MS = 15 * 60_000;

// Compteur par utilisateur de session (jamais par adresse : plusieurs owners derrière un même proxy ne se
// gênent pas, et une session volée ne contourne pas la limite en changeant d'adresse). Repli sur l'adresse si la
// session manquait (l'AuthGuard global répond alors 401 avant d'arriver ici).
function sessionTracker(req: Record<string, unknown>): string {
  const userId = (req.session as { user?: { id?: string } } | undefined)?.user?.id;
  return userId ?? String(req.ip ?? "unknown");
}

// Suppression immédiate et irréversible de l'organisation et du compte de l'owner (RGPD-02, D-16, D-17, D-18).
// L'org vient toujours de la session, jamais du corps. Réservée à l'owner.
@Controller("api/orgs/me/deletion")
export class OrgDeletionController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(OrgDeletionService) private readonly deletion: OrgDeletionService) {}

  // Exempté de TermsGuard (décision d'Anis, 2026-11-21) : un owner qui refuse de nouveaux textes doit pouvoir
  // supprimer son organisation.
  // 5 requêtes par 15 minutes et par utilisateur, refus compris : la route ressaisit le mot de passe (le
  // verifyPassword serveur échappe à la limite de débit HTTP de Better Auth) et ne laisse aucune seconde chance.
  @OrgRoles(["owner"])
  @AllowPendingTerms()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: DELETION_LIMIT, ttl: DELETION_TTL_MS, getTracker: sessionTracker } })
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
