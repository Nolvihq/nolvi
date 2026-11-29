import { IsEmail, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";
import { Transform } from "class-transformer";
import { IsSirenSiret } from "../../shared/is-siren-siret";

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === "string" ? value.trim() : value;

// Chaîne vide après trim -> undefined (champ optionnel absent).
const trimToUndefined = ({ value }: { value: unknown }): unknown => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

// Payload générique de POST /api/v1/contacts : un lead poussé par un outil externe.
// Aucun champ orgId / clientOrgId / id : le whitelist du ValidationPipe les retire (anti-overposting).
export class PushContactDto {
  // Requis : Contact.name est NOT NULL.
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  // trim + lowercase AVANT @IsEmail (sinon un email entouré d'espaces est rejeté) ; normalisé à l'écriture.
  @Transform(({ value }) => (typeof value === "string" ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;

  // Comme UpdateClientOrgDto : séparateurs retirés avant validation (Luhn, 9 ou 14 chiffres).
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.replace(/[\s.-]/g, "") : value))
  @IsSirenSiret()
  siren?: string;

  // 100 = limite de CreateClientOrgDto : ce champ alimente ClientOrg.name.
  @IsOptional()
  @Transform(trimToUndefined)
  @IsString()
  @MaxLength(100)
  organizationName?: string;

  @IsOptional()
  @Transform(trimToUndefined)
  @IsString()
  @MaxLength(100)
  city?: string;
}
