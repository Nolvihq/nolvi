import {
  IsBoolean, IsEmail, IsEnum, IsISO31661Alpha2, IsNumber, IsOptional, IsString, IsUrl, Matches, Max, MaxLength, Min,
  ValidateIf, registerDecorator, type ValidationOptions,
} from "class-validator";
import { Transform } from "class-transformer";
import { i18nValidationMessage } from "nestjs-i18n";
import { ROUTING_ADDRESS_MAX_LENGTH, ROUTING_ADDRESS_PATTERN } from "@kessel/shared";
import { IsSirenSiret } from "../../shared/is-siren-siret";

const ORG_NAME_MIN_LENGTH = 1;
const ORG_NAME_MAX_LENGTH = 120;
// Refusés (T-04-43) : catégorie Cc (contrôles C0, DEL, C1), contrôles bidi U+202A-202E et U+2066-2069 (usurpation
// d'affichage), marques directionnelles U+200E/200F et U+061C, zéro-largeur U+200B, joint de mots U+2060, BOM U+FEFF,
// séparateurs de ligne et de paragraphe U+2028/2029. ZWJ (U+200D) et ZWNJ (U+200C) restent permis : noms persans,
// emoji composés.
const INVISIBLE_CHARACTER = /[\p{Cc}\u200B\u200E\u200F\u061C\u2060\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/u;

// Nom d'org (ONB-05) : 1 à 120 points de code (un emoji compte pour 1), sans caractère de contrôle ni caractère invisible.
// Le rognage se fait en amont (@Transform) : un nom fait de blancs devient vide et est refusé.
function IsOrgName(opts?: ValidationOptions) {
  return (object: object, propertyName: string): void =>
    registerDecorator({
      name: "isOrgName",
      target: object.constructor,
      propertyName,
      options: opts,
      validator: {
        validate: (value: unknown) => {
          if (typeof value !== "string") return false;
          const length = [...value].length;
          return length >= ORG_NAME_MIN_LENGTH && length <= ORG_NAME_MAX_LENGTH && !INVISIBLE_CHARACTER.test(value);
        },
        defaultMessage: () =>
          `Le nom de l'organisation compte ${ORG_NAME_MIN_LENGTH} à ${ORG_NAME_MAX_LENGTH} caractères, sans caractère de contrôle ni caractère invisible.`,
      },
    });
}

// DTO PATCH /api/orgs/me/settings — tous les champs sont optionnels (mise à jour partielle).
// La validation de FORMAT du n° TVA (jsvat-next) est dans OrgSettingsService, pas ici.
// Messages de validation localisés via i18nValidationMessage (I18N-03).
export class UpdateOrgSettingsDto {
  // ONB-05 : nom de l'org (remplace le nom provisoire). Colonne NOT NULL : null rejeté en 400.
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @IsOrgName()
  name?: string;

  // Colonnes NOT NULL (vatRegime, country, defaultLocale, legalCountry, defaultVatRate) : null rejeté en 400,
  // ValidateIf ne saute que undefined (IsOptional laisserait null atteindre Prisma -> 500).
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(["FRANCHISE", "NORMAL", "INTRACOM"], {
    message: i18nValidationMessage("common.validation.IS_ENUM"),
  })
  vatRegime?: string;

  @IsOptional()
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  vatNumber?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @MaxLength(2, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  country?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(["fr", "en"], {
    message: i18nValidationMessage("common.validation.IS_ENUM"),
  })
  defaultLocale?: string;

  // https absolu uniquement : même règle que les emails (safeLogoUrl). Refuse javascript:, data:, http:, ftp:.
  @IsOptional()
  @IsUrl({ protocols: ["https"], require_protocol: true }, { message: i18nValidationMessage("common.validation.IS_URL") })
  logo?: string;

  @IsOptional()
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  brandColor?: string;

  // D-01 : SIRET du vendeur (14 chiffres, BT-29) ; le SIREN (BT-30) en est dérivé. Owner-only (gate au contrôleur).
  // Espaces/séparateurs strippés avant validation (Luhn + exception La Poste) ; stocké nettoyé (M5).
  // ValidateIf (et non IsOptional) : null est rejeté en 400 au lieu d'être traité comme « fourni ».
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === "string" ? value.replace(/[\s.-]/g, "") : value))
  @Matches(/^\d{14}$/, { message: i18nValidationMessage("common.validation.SIRET_LENGTH") })
  @IsSirenSiret()
  siret?: string;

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

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === "string" ? value.trim().toUpperCase() : value))
  @IsISO31661Alpha2()
  legalCountry?: string;

  // D-07 : taux de TVA par défaut de l'org (fraction 0..1, 4 décimales max ; Decimal(5,4) en base).
  @ValidateIf((_, value) => value !== undefined)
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

  // D-08/D-09 : option TVA sur les débits (régime NORMAL uniquement, règle au service).
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean({ message: i18nValidationMessage("common.validation.IS_BOOLEAN") })
  vatOnDebits?: boolean;

  // Nature d'opération par défaut des nouvelles factures.
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(["GOODS", "SERVICES", "MIXED"], { message: i18nValidationMessage("common.validation.IS_ENUM") })
  defaultOperationCategory?: string;

  // D-10 : surcharge de l'adresse de facturation électronique. "" -> null (effacement). Le préfixe SIREN
  // est vérifié au service (isValidRoutingAddress) car il dépend du SIRET effectif.
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" && value.trim() === "" ? null : value))
  @ValidateIf((_, value) => value !== null)
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @MaxLength(ROUTING_ADDRESS_MAX_LENGTH, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  @Matches(ROUTING_ADDRESS_PATTERN, { message: i18nValidationMessage("common.validation.ROUTING_ADDRESS") })
  routingAddress?: string | null;
}
