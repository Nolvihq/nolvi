import { Get, Inject, NotFoundException, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { InvoicesReadService } from "../invoices/invoices-read.service";
import {
  withoutBankDetailState,
  withoutBankListState,
  withoutTransmission,
  withoutTransmissionFlags,
} from "../invoices/public-invoice-view";
import { ApiOrg } from "./decorators/api-org.decorator";
import { V1Controller } from "./decorators/v1-controller.decorator";
import { ApiKeyUser, requireApiKeyCreator } from "./api-key-principal";
import { ok, paginated } from "./api-response";
import { InvoicesQueryV1Dto } from "./dto/invoices-query.dto";

// V1InvoicesController (INT-02) : lecture seule des factures par clé API, GET /api/v1/invoices et GET /api/v1/invoices/:id.
//
// Mêmes données que les outils MCP get_invoice et list_invoices : même service (InvoicesReadService) et même filtre de
// champs (public-invoice-view.ts), donc ni statut de transmission ni drapeaux réservés au web. Aucune route
// d'écriture : POST, PATCH et DELETE répondent 404.
//
// Enregistré dans AppModule (V1_APP_CONTROLLERS) et non dans V1Module : InvoicesReadService est un provider plat
// d'AppModule, le redéclarer en créerait une seconde instance. Les gardes sont résolus entre modules comme
// pour WebhookController.
//
// Garde du créateur de la clé : mêmes règles que le garde MCP, sur ces lectures financières. Un créateur qui n'est
// plus membre est refusé (403), un lecteur et une clé historique sans utilisateur lisent.
//
// Isolation org (T-02.1-20) : l'orgId ne vient que de @ApiOrg(). Id inconnu, d'une autre organisation ou mal formé :
// le même 404.
@V1Controller("invoices")
export class V1InvoicesController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService) {}

  // Pagination en mémoire sur la liste complète (comme les autres listes v1). overdueOnly n'est vrai que pour "true".
  @Get()
  async list(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Query() query: InvoicesQueryV1Dto) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const all = await this.invoicesRead.list(orgId, {
      projectId: query.projectId,
      overdueOnly: query.overdueOnly === "true",
    });
    const start = (query.page - 1) * query.limit;
    const items = all.slice(start, start + query.limit).map((item) => withoutBankListState(withoutTransmission(item)));
    return paginated(
      items,
      all.length,
      query.page,
      query.limit,
    );
  }

  @Get(":id")
  async detail(
    @ApiOrg() orgId: string,
    @ApiKeyUser() creatorUserId: string | null,
    @Param("id", new ParseUUIDPipe({ exceptionFactory: () => new NotFoundException() })) id: string,
  ) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const detail = await this.invoicesRead.getDetail(orgId, id);
    if (!detail) throw new NotFoundException();
    return ok(withoutBankDetailState(withoutTransmissionFlags(detail)));
  }
}
