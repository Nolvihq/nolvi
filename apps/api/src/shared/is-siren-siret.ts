import { registerDecorator, type ValidationOptions } from "class-validator";
import { isValidSirenSiret } from "@kessel/shared";

// Décorateur custom IsSirenSiret (FX-04) — délègue au validateur PUR partagé isValidSirenSiret
// (@kessel/shared : Luhn + exception réglementaire La Poste, 9 ou 14 chiffres). Source de vérité
// unique front/back : le web dérive un refine zod du même validateur, le serveur ce décorateur.
// Partagé par client-orgs (SIREN acheteur) et settings (SIREN vendeur, FX-01).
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
