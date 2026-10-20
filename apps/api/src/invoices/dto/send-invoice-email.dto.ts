import { IsEmail, IsIn, IsOptional, MaxLength } from "class-validator";

const MAX_EMAIL_LENGTH = 254;

// Corps de POST /api/invoices/:id/send et :id/reminder/send (D-06, D-09).
// Le destinataire est fourni par l'appelant (validé) ; la langue retombe sur Organization.defaultLocale.
export class SendInvoiceEmailDto {
  @IsEmail()
  @MaxLength(MAX_EMAIL_LENGTH)
  to!: string;

  @IsOptional()
  @IsIn(["fr", "en"])
  locale?: "fr" | "en";
}
