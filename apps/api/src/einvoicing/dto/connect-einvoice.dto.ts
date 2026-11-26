import { IsNotEmpty, IsString, MaxLength } from "class-validator";
import type { ConnectEInvoiceInput } from "@kessel/shared";

const CLIENT_ID_MAX_LENGTH = 200;
const CLIENT_SECRET_MAX_LENGTH = 500;

// DTO PUT /api/einvoicing/connection : seuls champs qui portent un secret, en écriture seule (D-05).
// Le ValidationPipe global (whitelist) retire tout autre champ.
//
// Messages STATIQUES, volontairement sans i18nValidationMessage : ce dernier recopie la valeur soumise dans le corps
// du 400 (`key|{"value":...}`), ce qui renverrait le secret client (T-06-512). Aucune valeur ne doit sortir.
export class ConnectEInvoiceDto implements ConnectEInvoiceInput {
  @IsString({ message: "clientId doit être une chaîne" })
  @IsNotEmpty({ message: "clientId ne peut pas être vide" })
  @MaxLength(CLIENT_ID_MAX_LENGTH, { message: `clientId ne doit pas dépasser ${CLIENT_ID_MAX_LENGTH} caractères` })
  clientId!: string;

  @IsString({ message: "clientSecret doit être une chaîne" })
  @IsNotEmpty({ message: "clientSecret ne peut pas être vide" })
  @MaxLength(CLIENT_SECRET_MAX_LENGTH, {
    message: `clientSecret ne doit pas dépasser ${CLIENT_SECRET_MAX_LENGTH} caractères`,
  })
  clientSecret!: string;
}
