import { IsBoolean, IsISO31661Alpha2, IsOptional, IsString, Matches, MaxLength, ValidateIf } from "class-validator";
import { Transform } from "class-transformer";
import { ROUTING_ADDRESS_MAX_LENGTH, ROUTING_ADDRESS_PATTERN } from "@kessel/shared";
import { IsSirenSiret } from "../../shared/is-siren-siret";

// D-15 : longueur max du code service Chorus Pro.
export const CLIENT_SERVICE_CODE_MAX_LENGTH = 100;
// Refuse les caractères de contrôle C0, DEL et les non-caractères U+FFFE / U+FFFF, comme le validateur XmlText de
// Factur-X (services/facturx/app/models.py, _XML_INVALID_CHARS) : sinon le code service figé à l'émission ferait
// échouer définitivement le Factur-X (WR-05).
// eslint-disable-next-line no-control-regex
const SERVICE_CODE_NO_CONTROL_CHARS = /^[^\u0000-\u001F\u007F\uFFFE\uFFFF]*$/;

// DTO de mise à jour d'une organisation cliente (CRM-05 / FX-04). Tous les champs optionnels.
// siren : les espaces/séparateurs sont STRIPPÉS avant validation (@Transform) — l'utilisateur peut
// saisir "552 100 554", on valide la valeur nettoyée puis on la persiste nettoyée (format pur).
export class UpdateClientOrgDto {
  // null rejeté (400) : colonne NOT NULL, ValidateIf ne saute que undefined.
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @MaxLength(100)
  name?: string;

  // null rejeté (400) : ValidateIf ne saute que undefined, pas d'effacement du SIREN.
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === "string" ? value.replace(/[\s.-]/g, "") : value))
  @IsSirenSiret()
  siren?: string;

  // FX-01 : pays de l'acheteur (ISO 3166-1 alpha-2, BT-55) + adresse postale (BG-8) pour la facture Factur-X.
  // Normalisé en majuscules avant validation (l'utilisateur peut saisir "fr").
  // null rejeté (400) : colonne NOT NULL.
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === "string" ? value.trim().toUpperCase() : value))
  @IsISO31661Alpha2()
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  street?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  // D-04 : acheteur public (Chorus Pro) ; aucune contrainte à la sauvegarde, la checklist bloque à l'émission.
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isPublicEntity?: boolean;

  // D-10 : surcharge de l'adresse de facturation électronique. "" -> null (effacement) ; préfixe SIREN vérifié au service.
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" && value.trim() === "" ? null : value))
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(ROUTING_ADDRESS_MAX_LENGTH)
  @Matches(ROUTING_ADDRESS_PATTERN)
  routingAddress?: string | null;

  // D-15 : code service Chorus Pro (optionnel). Trim puis "" -> null (effacement) ; 100 caractères max, sans caractère de contrôle.
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(CLIENT_SERVICE_CODE_MAX_LENGTH)
  @Matches(SERVICE_CODE_NO_CONTROL_CHARS, { message: "serviceCode ne doit pas contenir de caractère de contrôle" }) // i18n-ignore: message de validation class-validator, non rendu
  serviceCode?: string | null;
}
