import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

const MAX_PASSWORD_LENGTH = 256;
const MAX_ORG_NAME_LENGTH = 200;

// Corps de POST /api/orgs/me/deletion (DeleteOrgInput). keepInvoices est optionnel pour le DTO : son absence
// doit répondre 400 KEEP_INVOICES_REQUIRED (code explicite du service), pas un 400 générique. Le nom n'est pas
// rogné : la comparaison est stricte, c'est le service qui la fait.
export class DeleteOrgDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PASSWORD_LENGTH)
  password!: string;

  @IsString()
  @MaxLength(MAX_ORG_NAME_LENGTH)
  orgName!: string;

  @IsOptional()
  @IsBoolean()
  keepInvoices?: boolean;
}
