import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { I18nContext, I18nService } from "nestjs-i18n";
// jsvat-next est CommonJS : en bundle ESM (esbuild external), les named imports échouent au runtime
// (Node ne lit pas les named exports d'un module CJS). Import par défaut puis déstructuration.
import jsvatNext from "jsvat-next";
const { checkVAT, countries } = jsvatNext;
import Decimal from "decimal.js";
import { forOrg } from "@kessel/db";
import { isValidBrandColor } from "@kessel/shared";
import type { UpdateOrgSettingsDto } from "./dto/update-org-settings.dto";

// Repli si l'org est introuvable (le défaut base est 0.2000).
const DEFAULT_VAT_RATE_FALLBACK = "0.2";

// Champs TVA + locale + branding exposés par GET /api/orgs/me/settings.
export interface OrgSettingsDto {
  vatRegime: string | null;
  vatNumber: string | null;
  country: string | null;
  defaultLocale: string | null;
  logo: string | null;
  brandColor: string | null;
  // FX-01 : identité légale vendeur (EN16931).
  siren: string | null;
  legalStreet: string | null;
  legalPostalCode: string | null;
  legalCity: string | null;
  legalCountry: string | null;
  // D-07 : taux de TVA par défaut (string Decimal "0.2000").
  defaultVatRate: string;
  // D-08 : email de contact public de l'agence (jamais l'email de connexion de l'owner).
  contactEmail: string | null;
}

// Forme brute lue en base (defaultVatRate = Decimal Prisma / string selon le client).
type OrgSettingsRow = Omit<OrgSettingsDto, "defaultVatRate"> & { defaultVatRate: { toString(): string } | null };

@Injectable()
export class OrgSettingsService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(I18nService) private readonly i18n: I18nService) {}

  // Lecture des settings TVA/locale/branding de l'org — accessible à tous les membres (pas owner-only).
  async getOrgSettings(orgId: string): Promise<OrgSettingsDto> {
    const org = await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: { vatRegime: true, vatNumber: true, country: true, defaultLocale: true, logo: true, brandColor: true,
        siren: true, legalStreet: true, legalPostalCode: true, legalCity: true, legalCountry: true,
        defaultVatRate: true, contactEmail: true },
    });
    const o = org as OrgSettingsRow | null;
    return {
      vatRegime: o?.vatRegime ?? null,
      vatNumber: o?.vatNumber ?? null,
      country: o?.country ?? null,
      defaultLocale: o?.defaultLocale ?? null,
      logo: o?.logo ?? null,
      brandColor: o?.brandColor ?? null,
      siren: o?.siren ?? null,
      legalStreet: o?.legalStreet ?? null,
      legalPostalCode: o?.legalPostalCode ?? null,
      legalCity: o?.legalCity ?? null,
      legalCountry: o?.legalCountry ?? null,
      defaultVatRate: new Decimal(String(o?.defaultVatRate ?? DEFAULT_VAT_RATE_FALLBACK)).toFixed(4),
      contactEmail: o?.contactEmail ?? null,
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
    if (dto.vatRegime !== undefined) data["vatRegime"] = dto.vatRegime;
    if (dto.vatNumber !== undefined) data["vatNumber"] = dto.vatNumber;
    if (dto.country !== undefined) data["country"] = dto.country;
    if (dto.defaultLocale !== undefined) data["defaultLocale"] = dto.defaultLocale;
    if (dto.logo !== undefined) data["logo"] = dto.logo;
    if (dto.brandColor !== undefined) data["brandColor"] = dto.brandColor;
    if (dto.siren !== undefined) data["siren"] = dto.siren;
    if (dto.legalStreet !== undefined) data["legalStreet"] = dto.legalStreet;
    if (dto.legalPostalCode !== undefined) data["legalPostalCode"] = dto.legalPostalCode;
    if (dto.legalCity !== undefined) data["legalCity"] = dto.legalCity;
    if (dto.legalCountry !== undefined) data["legalCountry"] = dto.legalCountry;
    if (dto.contactEmail !== undefined) data["contactEmail"] = dto.contactEmail;
    // Taux passé en string pour éviter tout artefact flottant vers Decimal(5,4).
    if (dto.defaultVatRate !== undefined) data["defaultVatRate"] = String(dto.defaultVatRate);

    await forOrg(orgId).organization.update({
      where: { id: orgId },
      data: data as never,
    });

    return this.getOrgSettings(orgId);
  }
}
