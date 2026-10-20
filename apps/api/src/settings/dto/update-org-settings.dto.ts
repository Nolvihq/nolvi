import {
  IsEmail, IsEnum, IsISO31661Alpha2, IsNumber, IsOptional, IsString, IsUrl, Max, MaxLength, Min, ValidateIf,
} from "class-validator";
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

  // D-07 : taux de TVA par défaut de l'org (fraction 0..1, 4 décimales max ; Decimal(5,4) en base).
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 }, { message: i18nValidationMessage("common.validation.IS_NUMBER") })
  @Min(0, { message: i18nValidationMessage("common.validation.MIN") })
  @Max(1, { message: i18nValidationMessage("common.validation.MAX") })
  defaultVatRate?: number;

  // D-08 : email de contact public de l'agence (page « lien expiré », Reply-To). "" -> null (effacement).
  @IsOptional()
  @Transform(({ value }) => (value === "" ? null : value))
  @ValidateIf((_, value) => value !== null)
  @IsEmail({}, { message: i18nValidationMessage("common.validation.IS_EMAIL") })
  @MaxLength(254, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  contactEmail?: string | null;
}
