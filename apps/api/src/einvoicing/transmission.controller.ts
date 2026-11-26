import { Controller, Get, HttpCode, Inject, NotFoundException, Param, Post } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { InvoiceTransmissionLookupDto } from "@kessel/shared";
import { isUUID } from "class-validator";
import { requireOrg } from "../shared/require-org";
import { CollectionDispatchService } from "./collection-dispatch.service";
import { TransmissionDispatchService } from "./transmission-dispatch.service";
import { TransmissionReadService } from "./transmission-read.service";

// api/einvoicing : transmission à la plateforme agréée (EINV-02, EINV-03, A-21, D-13).
//
// Renvoi : réservé à l'owner (un membre reçoit 403). Détail : tout membre de l'org (le RolesGuard global bloque le viewer
// comme pour la fiche facture). Scoping : orgId = requireOrg(session), seule entrée des services ; une transmission ou une
// facture d'une autre org répond 404. Aucune route /api/v1 ni outil MCP ne duplique ces routes.
@Controller("api/einvoicing")
export class TransmissionController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(TransmissionDispatchService) private readonly dispatch: TransmissionDispatchService,
    @Inject(TransmissionReadService) private readonly read: TransmissionReadService,
    @Inject(CollectionDispatchService) private readonly collection: CollectionDispatchService,
  ) {}

  // Renvoie une transmission FAILED que la PA n'a jamais acceptée : mêmes octets figés, nouvel envoi au prochain passage.
  @OrgRoles(["owner"])
  @Post("transmissions/:id/retry")
  @HttpCode(204)
  async retry(@Session() session: UserSession<typeof auth>, @Param("id") id: string): Promise<void> {
    await this.dispatch.requestRetry(requireOrg(session), id);
  }

  // Remet en file la notice d'encaissement (212) FAILED d'une transmission déposée. Owner seul ; id invalide ou notice
  // d'une autre org : 404. Aucun outil MCP ni route /api/v1 ne l'expose (D-22).
  @OrgRoles(["owner"])
  @Post("transmissions/:id/collection/retry")
  @HttpCode(204)
  async retryCollection(@Session() session: UserSession<typeof auth>, @Param("id") id: string): Promise<void> {
    const orgId = requireOrg(session);
    if (!isUUID(id)) throw new NotFoundException({
      message: "Notification d'encaissement introuvable dans l'organisation.",
      i18nKey: "api.einvoicing.collection_not_found",
    });
    await this.collection.requestResend(orgId, id);
  }

  // Détail de la transmission d'une facture : statut, historique, droit de renvoi. Facture inconnue de l'org : 404.
  @Get("invoices/:invoiceId/transmission")
  async detail(
    @Session() session: UserSession<typeof auth>,
    @Param("invoiceId") invoiceId: string,
  ): Promise<InvoiceTransmissionLookupDto> {
    const lookup = isUUID(invoiceId) ? await this.read.lookup(requireOrg(session), invoiceId) : null;
    if (!lookup) throw new NotFoundException({
      message: "Facture introuvable dans l'organisation.",
      i18nKey: "api.einvoicing.invoice_not_found",
    });
    return lookup;
  }
}
