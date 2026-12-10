import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseFilters,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { CrmService } from "@nolvi/crm";
import { ApiKeyGuard } from "./guards/api-key.guard";
import { ApiKeyThrottlerGuard } from "./guards/api-key-throttler.guard";
import { ApiOrg } from "./decorators/api-org.decorator";
import { ApiKeyUser, requireApiKeyCreator } from "./api-key-principal";
import { V1ExceptionFilter } from "./v1-exception.filter";
import { PushContactDto } from "./dto/push-contact.dto";
import { ContactsQueryV1Dto } from "./dto/contacts-query.dto";
import { ok, paginated } from "./api-response";

// V1ContactsController — GET /api/v1/contacts (liste, recherche, détail) et POST /api/v1/contacts : un outil externe (prospect-engine, Lemlist, Zapier, n8n)
// pousse un lead qui a répondu, puis crée le deal via POST /api/v1/deals avec l'id renvoyé.
//
// Authentification : identique à V1DealsController (@AllowAnonymous + ApiKeyGuard en premier,
// ApiKeyThrottlerGuard, @Throttle par clé).
//
// Isolation org : orgId lu UNIQUEMENT par @ApiOrg() (clé API), jamais depuis le body.
//
// Réponse : le contact + `created` ; 201 si créé, 200 si l'email existait déjà dans l'org.
//
// Payload : name, email requis ; siren (9 ou 14 chiffres, Luhn), organizationName, city optionnels.
// `city` n'est utilisé qu'avec un `siren` (création de la ClientOrg) : Contact n'a pas de colonne city
// et il n'y a pas de migration.
//
// GET /api/v1/contacts?q=&page=&limit= (INT-01) : recherche q (nom ou email, insensible à la casse) et pagination
// faites en base par CrmService.searchContacts, du plus récent au plus ancien. Réponse paginated(ContactDto[]).
// GET /api/v1/contacts/:id : ok(ContactDto) ; id inconnu, d'une autre organisation ou mal formé : le même 404.
//
// Rôle du créateur de la clé (requireApiKeyCreator, relu à chaque appel, avant toute lecture ou écriture) : un ex-membre
// est refusé (403) partout ; les lectures acceptent un lecteur et une clé historique sans utilisateur ; le POST refuse
// un lecteur et une clé historique.
@Controller("api/v1/contacts")
@AllowAnonymous()
@UseFilters(V1ExceptionFilter)
@UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard)
@Throttle({ default: { ttl: 60_000, limit: Number(process.env.API_RATE_LIMIT_PER_MIN ?? 100) } })
export class V1ContactsController {
  constructor(@Inject(CrmService) private readonly crm: CrmService) {}

  @Get()
  async list(@ApiOrg() orgId: string, @ApiKeyUser() creatorUserId: string | null, @Query() query: ContactsQueryV1Dto) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const { items, total } = await this.crm.searchContacts(orgId, query);
    return paginated(items, total, query.page, query.limit);
  }

  @Get(":id")
  async detail(
    @ApiOrg() orgId: string,
    @ApiKeyUser() creatorUserId: string | null,
    @Param("id", new ParseUUIDPipe({ exceptionFactory: () => new NotFoundException() })) id: string,
  ) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: true, allowViewer: true });
    const contact = await this.crm.getContact(orgId, id);
    if (!contact) throw new NotFoundException();
    return ok(contact);
  }

  @Post()
  async push(
    @ApiOrg() orgId: string,
    @ApiKeyUser() creatorUserId: string | null,
    @Body() dto: PushContactDto,
    @Res({ passthrough: true }) res: { status(code: number): unknown },
  ) {
    await requireApiKeyCreator(orgId, creatorUserId, { allowLegacy: false, allowViewer: false });
    const { contact, created } = await this.crm.upsertContactByEmail(orgId, dto);
    // @Post vaut 201 par défaut ; @HttpCode n'est pas dynamique.
    if (!created) res.status(HttpStatus.OK);
    return ok({ ...contact, created });
  }
}
