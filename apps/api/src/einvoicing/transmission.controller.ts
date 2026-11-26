import { Controller, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import { requireOrg } from "../shared/require-org";
import { TransmissionDispatchService } from "./transmission-dispatch.service";

// api/einvoicing/transmissions : actions de l'owner sur une transmission à la plateforme agréée (EINV-02, A-21, D-13).
//
// RBAC : réservé à l'owner (un membre reçoit 403). Scoping : orgId = requireOrg(session), seule entrée du service ;
// une transmission d'une autre org répond 404. Aucune route /api/v1 ni outil MCP ne duplique cette action.
@Controller("api/einvoicing/transmissions")
export class TransmissionController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(TransmissionDispatchService) private readonly dispatch: TransmissionDispatchService) {}

  // Renvoie une transmission FAILED que la PA n'a jamais acceptée : mêmes octets figés, nouvel envoi au prochain passage.
  @OrgRoles(["owner"])
  @Post(":id/retry")
  @HttpCode(204)
  async retry(@Session() session: UserSession<typeof auth>, @Param("id") id: string): Promise<void> {
    await this.dispatch.requestRetry(requireOrg(session), id);
  }
}
