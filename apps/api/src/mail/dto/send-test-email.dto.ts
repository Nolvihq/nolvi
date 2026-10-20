import { IsEmail, IsOptional, MaxLength } from "class-validator";

/** Corps de POST /api/settings/email/test : destinataire optionnel (défaut = email de l'owner connecté). */
export class SendTestEmailDto {
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  to?: string;
}
