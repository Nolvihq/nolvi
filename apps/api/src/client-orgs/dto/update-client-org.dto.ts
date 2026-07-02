import {
  IsOptional,
  IsString,
  MaxLength,
  registerDecorator,
  type ValidationOptions,
} from "class-validator";
import { Transform } from "class-transformer";
import { isValidSirenSiret } from "@kessel/shared";

// Décorateur custom IsSirenSiret (FX-04) — délègue au validateur PUR partagé isValidSirenSiret
// (@kessel/shared : Luhn + exception réglementaire La Poste, 9 ou 14 chiffres). Source de vérité
// unique front/back : le web dérive un refine zod du même validateur, le serveur ce décorateur.
export function IsSirenSiret(opts?: ValidationOptions) {
  return (object: object, propertyName: string): void =>
    registerDecorator({
      name: "isSirenSiret",
      target: object.constructor,
      propertyName,
      options: opts,
      validator: {
        validate: (value: unknown) => typeof value === "string" && isValidSirenSiret(value),
        defaultMessage: () => "SIREN/SIRET invalide (9 ou 14 chiffres, checksum Luhn).",
      },
    });
}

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
}
