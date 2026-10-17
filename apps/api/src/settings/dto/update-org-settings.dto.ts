import { IsEnum, IsISO31661Alpha2, IsOptional, IsString, IsUrl, MaxLength } from "class-validator";
import { Transform } from "class-transformer";
import { i18nValidationMessage } from "nestjs-i18n";
import { IsSirenSiret } from "../../shared/is-siren-siret";

// DTO PATCH /api/orgs/me/settings — tous les champs sont optionnels (mise à jour partielle).
// La validation de FORMAT du n° TVA (jsvat-next) est dans OrgSettingsService, pas ici.
// Messages de validation localisés via i18nValidationMessage (I18N-03).
export class UpdateOrgSettingsDto {
  @IsOptional()
  @IsEnum(["FRANCHISE", "NORMAL", "INTRACOM"], {
    message: i18nValidationMessage("common.validation.IS_ENUM"),
  })
  vatRegime?: string;

  @IsOptional()
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  vatNumber?: string;

  @IsOptional()
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @MaxLength(2, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  country?: string;

  @IsOptional()
  @IsEnum(["fr", "en"], {
    message: i18nValidationMessage("common.validation.IS_ENUM"),
  })
  defaultLocale?: string;

  @IsOptional()
  @IsUrl({}, { message: i18nValidationMessage("common.validation.IS_URL") })
  logo?: string;

  @IsOptional()
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  brandColor?: string;

  // FX-01 : identité légale du vendeur (EN16931 BT-30 / BG-5). Owner-only (gate au contrôleur).
  // Espaces/séparateurs strippés avant validation Luhn ; stocké nettoyé.
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.replace(/[\s.-]/g, "") : value))
  @IsSirenSiret()
  siren?: string;

  @IsOptional()
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @MaxLength(200, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  legalStreet?: string;

  @IsOptional()
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @MaxLength(20, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  legalPostalCode?: string;

  @IsOptional()
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @MaxLength(100, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  legalCity?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim().toUpperCase() : value))
  @IsISO31661Alpha2()
  legalCountry?: string;
}
