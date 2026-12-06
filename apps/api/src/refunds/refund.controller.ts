import { Controller, Get, Inject, NotFoundException, Param } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@nolvi/auth";
import type { RefundLookupDto } from "@nolvi/shared";
import { isUUID } from "class-validator";
import { requireOrg } from "../shared/require-org";
import { RefundReadService } from "./refund-read.service";

// api/invoices/:creditNoteId/refund : lecture et actions de l'owner sur le remboursement d'un avoir (RFD-02, RFD-04, D-19).
//
// Détail : tout membre de l'org (le RolesGuard global bloque le viewer comme pour la fiche facture). Scoping : orgId =
// requireOrg(session), seule entrée des services ; un avoir d'une autre org, un identifiant qui n'est pas celui d'un
// avoir ou un avoir sans ligne répondent 404. Aucune route /api/v1 ni outil MCP ne duplique ces routes.
@Controller("api")
export class RefundController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(RefundReadService) private readonly read: RefundReadService) {}

  // Remboursement d'un avoir : statut, historique, droits d'action. { refund: null } pour un avoir sans remboursement.
  @Get("invoices/:creditNoteId/refund")
  async detail(
    @Session() session: UserSession<typeof auth>,
    @Param("creditNoteId") creditNoteId: string,
  ): Promise<RefundLookupDto> {
    const lookup = isUUID(creditNoteId) ? await this.read.lookup(requireOrg(session), creditNoteId) : null;
    if (!lookup) throw new NotFoundException({
      message: "Avoir introuvable dans l'organisation.",
      i18nKey: "api.refunds.not_found",
    });
    return lookup;
  }
}
