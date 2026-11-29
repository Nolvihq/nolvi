import { Controller, Get, Inject, NotFoundException, Param, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { I18nContext } from "nestjs-i18n";
import { LEGAL_DOCUMENT_SLUG, type LegalDocument, type LegalDocumentDto } from "@kessel/shared";
import { toApiLocale } from "../i18n/locale";
import { LegalDocumentsService } from "../legal/legal-documents.service";

// GET /api/public/legal/:slug : textes légaux lus sans session (D-23). Public par construction :
// @AllowAnonymous() hors de l'AuthGuard global, throttlé comme la config publique d'inscription (T-04-48).
// Le slug est validé contre la liste fermée de LEGAL_DOCUMENT_SLUG : il ne désigne jamais un chemin (T-04-45).
// La langue de la requête est réduite à fr ou en avant de choisir le modèle (T-06-152).
@Controller("api/public/legal")
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class PublicLegalController {
  constructor(@Inject(LegalDocumentsService) private readonly documents: LegalDocumentsService) {}

  @AllowAnonymous()
  @Get(":slug")
  get(@Param("slug") slug: string): Promise<LegalDocumentDto> {
    const entry = (Object.entries(LEGAL_DOCUMENT_SLUG) as [LegalDocument, string][]).find(([, value]) => value === slug);
    if (!entry) throw new NotFoundException();
    return this.documents.get(entry[0], toApiLocale(I18nContext.current()?.lang));
  }
}
