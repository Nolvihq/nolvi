import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { I18nContext, I18nService } from "nestjs-i18n";
// jsvat-next est CommonJS : en bundle ESM (esbuild external), les named imports échouent au runtime
// (Node ne lit pas les named exports d'un module CJS). Import par défaut puis déstructuration.
import jsvatNext from "jsvat-next";
const { checkVAT, countries } = jsvatNext;
import Decimal from "decimal.js";
import { basePrisma, forOrg, type Prisma } from "@kessel/db";
import { deriveSiren, EINVOICE_ERROR_CODE, isValidBrandColor, isValidRoutingAddress } from "@kessel/shared";
import type { UpdateOrgSettingsDto } from "./dto/update-org-settings.dto";

// Repli si l'org est introuvable (le défaut base est 0.2000).
const DEFAULT_VAT_RATE_FALLBACK = "0.2";

// Champs TVA + locale + branding exposés par GET /api/orgs/me/settings.
export interface OrgSettingsDto {
  // ONB-05 : nom de l'org et fin de l'assistant de premier lancement (null = assistant à faire).
  name: string;
  onboardingCompletedAt: string | null;
  vatRegime: string | null;
  vatNumber: string | null;
  country: string | null;
  defaultLocale: string | null;
  logo: string | null;
  brandColor: string | null;
  // FX-01 / D-01 : identité légale vendeur (EN16931). SIRET 14 chiffres ; un SIRET hérité à 9 chiffres est renvoyé tel quel (D-02).
  siret: string | null;
  legalStreet: string | null;
  legalPostalCode: string | null;
  legalCity: string | null;
  legalCountry: string | null;
  // D-07 : taux de TVA par défaut (string Decimal "0.2000").
  defaultVatRate: string;
  // D-08 : email de contact public de l'agence (jamais l'email de connexion de l'owner).
  contactEmail: string | null;
  // Réforme : option TVA sur les débits (D-08), nature d'opération par défaut, surcharge d'adresse de routage (D-10).
  vatOnDebits: boolean;
  defaultOperationCategory: string;
  routingAddress: string | null;
}

// État courant lu avant une mise à jour qui dépend d'autres champs (régime, SIRET, routage).
interface CurrentLegalState {
  vatRegime: string | null;
  siret: string | null;
  routingAddress: string | null;
}

// Forme brute lue en base (defaultVatRate = Decimal Prisma / string selon le client).
type OrgSettingsRow = Omit<OrgSettingsDto, "defaultVatRate" | "onboardingCompletedAt"> & {
  defaultVatRate: { toString(): string } | null;
  onboardingCompletedAt: Date | null;
};

@Injectable()
export class OrgSettingsService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(I18nService) private readonly i18n: I18nService) {}

  // Lecture des settings TVA/locale/branding de l'org — accessible à tous les membres (pas owner-only).
  async getOrgSettings(orgId: string): Promise<OrgSettingsDto> {
    const org = await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: { name: true, onboardingCompletedAt: true, vatRegime: true, vatNumber: true, country: true, defaultLocale: true, logo: true, brandColor: true,
        siret: true, legalStreet: true, legalPostalCode: true, legalCity: true, legalCountry: true,
        defaultVatRate: true, contactEmail: true, vatOnDebits: true, defaultOperationCategory: true,
        routingAddress: true },
    });
    const o = org as OrgSettingsRow | null;
    return {
      name: o?.name ?? "",
      onboardingCompletedAt: o?.onboardingCompletedAt?.toISOString() ?? null,
      vatRegime: o?.vatRegime ?? null,
      vatNumber: o?.vatNumber ?? null,
      country: o?.country ?? null,
      defaultLocale: o?.defaultLocale ?? null,
      logo: o?.logo ?? null,
      brandColor: o?.brandColor ?? null,
      siret: o?.siret ?? null,
      legalStreet: o?.legalStreet ?? null,
      legalPostalCode: o?.legalPostalCode ?? null,
      legalCity: o?.legalCity ?? null,
      legalCountry: o?.legalCountry ?? null,
      defaultVatRate: new Decimal(String(o?.defaultVatRate ?? DEFAULT_VAT_RATE_FALLBACK)).toFixed(4),
      contactEmail: o?.contactEmail ?? null,
      vatOnDebits: o?.vatOnDebits ?? false,
      defaultOperationCategory: o?.defaultOperationCategory ?? "SERVICES",
      routingAddress: o?.routingAddress ?? null,
    };
  }

  // Mise à jour des settings TVA/locale de l'org (owner-only — RBAC au contrôleur).
  // Valide le format du n° TVA via jsvat-next si fourni (T-7-04 : validation serveur obligatoire).
  async updateOrgSettings(orgId: string, dto: UpdateOrgSettingsDto): Promise<OrgSettingsDto> {
    if (dto.vatNumber !== undefined && dto.vatNumber !== "") {
      const valid = checkVAT(dto.vatNumber, countries).isValidFormat;
      if (!valid) {
        const msg = this.i18n.translate("common.errors.vat_number_invalid", {
          lang: I18nContext.current()?.lang ?? "fr",
        });
        throw new BadRequestException(msg);
      }
    }

    // Validation brandColor : format hex #RRGGBB obligatoire (T-8-css anti CSS injection).
    if (dto.brandColor !== undefined && dto.brandColor !== "") {
      if (!isValidBrandColor(dto.brandColor)) {
        const msg = this.i18n.translate("common.errors.brand_color_invalid", {
          lang: I18nContext.current()?.lang ?? "fr",
        });
        throw new BadRequestException(msg);
      }
    }

    // Ne mettre à jour que les champs explicitement fournis dans le DTO (mise à jour partielle).
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data["name"] = dto.name;
    if (dto.vatRegime !== undefined) data["vatRegime"] = dto.vatRegime;
    if (dto.vatNumber !== undefined) data["vatNumber"] = dto.vatNumber;
    if (dto.country !== undefined) data["country"] = dto.country;
    if (dto.defaultLocale !== undefined) data["defaultLocale"] = dto.defaultLocale;
    if (dto.logo !== undefined) data["logo"] = dto.logo;
    if (dto.brandColor !== undefined) data["brandColor"] = dto.brandColor;
    if (dto.siret !== undefined) data["siret"] = dto.siret;
    if (dto.vatOnDebits !== undefined) data["vatOnDebits"] = dto.vatOnDebits;
    if (dto.defaultOperationCategory !== undefined) data["defaultOperationCategory"] = dto.defaultOperationCategory;
    if (dto.routingAddress !== undefined) data["routingAddress"] = dto.routingAddress;
    // Pitfall 7 : hors régime NORMAL l'option débits n'a pas de sens -> remise à false avec le changement de régime.
    if (dto.vatRegime !== undefined && dto.vatRegime !== "NORMAL") data["vatOnDebits"] = false;
    if (dto.legalStreet !== undefined) data["legalStreet"] = dto.legalStreet;
    if (dto.legalPostalCode !== undefined) data["legalPostalCode"] = dto.legalPostalCode;
    if (dto.legalCity !== undefined) data["legalCity"] = dto.legalCity;
    if (dto.legalCountry !== undefined) data["legalCountry"] = dto.legalCountry;
    if (dto.contactEmail !== undefined) data["contactEmail"] = dto.contactEmail;
    // Taux passé en string pour éviter tout artefact flottant vers Decimal(5,4).
    if (dto.defaultVatRate !== undefined) data["defaultVatRate"] = String(dto.defaultVatRate);

    const needsCurrent =
      dto.vatOnDebits !== undefined || dto.vatRegime !== undefined || dto.siret !== undefined || dto.routingAddress !== undefined;
    if (needsCurrent) {
      await this.updateWithLegalChecks(orgId, dto, data);
    } else {
      await forOrg(orgId).organization.update({
        where: { id: orgId },
        data: data as never,
      });
    }

    return this.getOrgSettings(orgId);
  }

  // WR-03 : lecture de l'état courant, validations croisées (débits, routage) et écriture dans UNE transaction
  // sous verrou de ligne : deux PATCH concurrents (SIRET / routage) sont sérialisés, aucune incohérence n'est
  // persistée. orgId explicite : basePrisma n'est pas scopé (organization.id == orgId).
  private async updateWithLegalChecks(orgId: string, dto: UpdateOrgSettingsDto, data: Record<string, unknown>): Promise<void> {
    await basePrisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "organization" WHERE "id" = ${orgId} FOR UPDATE`;
      const current = (await tx.organization.findUnique({
        where: { id: orgId },
        select: { vatRegime: true, siret: true, routingAddress: true },
      })) as CurrentLegalState | null;
      const state: CurrentLegalState = current ?? { vatRegime: null, siret: null, routingAddress: null };
      this.assertVatOnDebitsAllowed(dto, state);
      this.assertRoutingAddressMatches(dto, state);
      await this.assertSirenMatchesPaConnection(tx, orgId, dto);
      await tx.organization.update({ where: { id: orgId }, data: data as never });
    });
  }

  // D-08 : l'option débits n'existe qu'en régime NORMAL ; le régime effectif est celui du PATCH s'il est fourni.
  private assertVatOnDebitsAllowed(dto: UpdateOrgSettingsDto, current: CurrentLegalState): void {
    if (dto.vatOnDebits !== true) return;
    const regime = dto.vatRegime ?? current.vatRegime;
    if (regime !== "NORMAL") this.throwBadRequest("common.errors.vat_on_debits_requires_normal");
  }

  // D-10 : la surcharge de routage effective doit commencer par le SIREN du SIRET effectif
  // (couvre aussi un changement de SIRET qui invaliderait une surcharge existante).
  private assertRoutingAddressMatches(dto: UpdateOrgSettingsDto, current: CurrentLegalState): void {
    const routing = dto.routingAddress !== undefined ? dto.routingAddress : current.routingAddress;
    if (routing === null) return;
    if (!isValidRoutingAddress(routing, dto.siret !== undefined ? dto.siret : current.siret)) {
      this.throwBadRequest("common.errors.routing_address_prefix_mismatch");
    }
  }

  // Une connexion à la plateforme agréée (ACTIVE ou BLOCKED) est liée au SIREN de la société de la PA, comparé à celui de
  // l'org au seul moment de la connexion (A-16). Un SIRET d'un autre SIREN ferait émettre les factures sous un vendeur
  // différent du compte PA : refus 409 SIREN_MISMATCH, l'owner déconnecte d'abord la plateforme (une ligne DISCONNECTED
  // ne bloque plus, la reconnexion rejoue la comparaison). Un autre établissement du même SIREN reste permis.
  private async assertSirenMatchesPaConnection(
    tx: Prisma.TransactionClient,
    orgId: string,
    dto: UpdateOrgSettingsDto,
  ): Promise<void> {
    if (dto.siret === undefined) return;
    const connection = await tx.eInvoiceConnection.findUnique({
      where: { orgId },
      select: { status: true, companySiren: true },
    });
    if (!connection || connection.companySiren === null) return;
    if (connection.status !== "ACTIVE" && connection.status !== "BLOCKED") return;
    const orgSiren = deriveSiren(dto.siret);
    if (orgSiren === connection.companySiren) return;
    throw new ConflictException({
      code: EINVOICE_ERROR_CODE.SIREN_MISMATCH,
      message: this.i18n.translate("common.errors.siret_siren_differs_from_pa_connection", {
        lang: I18nContext.current()?.lang ?? "fr",
      }),
      paSiren: connection.companySiren,
      orgSiren,
    });
  }

  private throwBadRequest(key: string): never {
    throw new BadRequestException(this.i18n.translate(key, { lang: I18nContext.current()?.lang ?? "fr" }));
  }
}
