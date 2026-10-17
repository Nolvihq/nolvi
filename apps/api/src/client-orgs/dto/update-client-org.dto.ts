import { IsISO31661Alpha2, IsOptional, IsString, MaxLength } from "class-validator";
import { Transform } from "class-transformer";
import { IsSirenSiret } from "../../shared/is-siren-siret";

// DTO de mise à jour d'une organisation cliente (CRM-05 / FX-04). Tous les champs optionnels.
// siren : les espaces/séparateurs sont STRIPPÉS avant validation (@Transform) — l'utilisateur peut
// saisir "552 100 554", on valide la valeur nettoyée puis on la persiste nettoyée (format pur).
export class UpdateClientOrgDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.replace(/[\s.-]/g, "") : value))
  @IsSirenSiret()
  siren?: string;

  // FX-01 : pays de l'acheteur (ISO 3166-1 alpha-2, BT-55) + adresse postale (BG-8) pour la facture Factur-X.
  // Normalisé en majuscules avant validation (l'utilisateur peut saisir "fr").
  @IsOptional()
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
}
